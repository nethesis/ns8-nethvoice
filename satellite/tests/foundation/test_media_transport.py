import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from aiohttp import web
from aiohttp.test_utils import TestServer
import aiohttp

from voice_agent.media import AudioBridge, AudioBuffer, AsteriskWebSocketMedia, FRAME_SECONDS, PCMU_SILENCE
from voice_agent import media as media_module
from voice_agent.providers.realtime import ProviderError


@pytest.mark.asyncio
async def test_audio_buffer_preserves_fragments_and_bounds_bytes():
    buffer = AudioBuffer()
    buffer.append(b'a' * 79)
    frame = asyncio.create_task(buffer.frame())
    await asyncio.sleep(0)
    assert not frame.done()
    buffer.append(b'b' * 81)
    assert await frame == b'a' * 79 + b'b' * 81
    buffer.append(b'c' * 16000)
    with pytest.raises(ProviderError):
        buffer.append(b'x')
    buffer.close()
    assert await buffer.frame() is None and buffer.pending_bytes == 0


@pytest.mark.asyncio
async def test_suppressed_input_is_padded_without_losing_partial_audio():
    source = AudioBuffer()
    source.append(b'a' * 79)
    sent = []

    async def send(frame):
        sent.append(frame)
        if len(sent) == 2:
            source.append(b'b' * 81 + PCMU_SILENCE)
        if len(sent) == 4:
            source.close()

    bridge = AudioBridge(SimpleNamespace(input=source), SimpleNamespace(send_audio=send), pytest.fail)
    await asyncio.wait_for(bridge._pump_input(), 1)
    assert sent == [PCMU_SILENCE, PCMU_SILENCE, b'a' * 79 + b'b' * 81, PCMU_SILENCE]
    assert bridge.input_real_frames == bridge.input_silence_frames == 2
    assert bridge.max_input_gap_ms >= 19
    assert bridge.max_real_input_gap_ms >= 39


@pytest.mark.asyncio
async def test_real_frame_after_padding_sets_one_idle_interval():
    clock = asyncio.get_running_loop().time
    reads = []
    class Source:
        async def frame(self, *, deadline, max_frames):
            reads.append((clock(), deadline))
            return (b'', bytes(160), None)[len(reads) - 1]

    async def send(frame):
        pass

    bridge = AudioBridge(SimpleNamespace(input=Source()), SimpleNamespace(send_audio=send), pytest.fail)
    await bridge._pump_input()
    at, deadline = reads[-1]
    assert deadline - at <= FRAME_SECONDS


@pytest.mark.asyncio
async def test_idle_clock_skips_missed_slots_after_a_stall():
    source = AudioBuffer()
    clock = asyncio.get_running_loop().time
    finished = []
    started = []

    async def send(frame):
        assert frame == PCMU_SILENCE
        started.append(clock())
        if len(started) == 1:
            await asyncio.sleep(4 * FRAME_SECONDS)
        if len(started) == 3:
            source.close()
        finished.append(clock())

    bridge = AudioBridge(SimpleNamespace(input=source), SimpleNamespace(send_audio=send), pytest.fail)
    await asyncio.wait_for(bridge._pump_input(), 1)
    assert len(started) == bridge.input_silence_frames == 3
    assert all(start - finish >= .015 for start, finish in zip(started[1:], finished))


@pytest.mark.asyncio
@pytest.mark.parametrize('wrong_identity', [False, True])
async def test_media_validates_identity_and_reports_eof(wrong_identity):
    connection = '00000000-0000-4000-8000-000000000001'
    gate = asyncio.Event()
    received = []

    async def media(request):
        assert request.headers['Authorization'] == aiohttp.encode_basic_auth('ari', 'password')
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        await ws.send_json({'event': 'MEDIA_START', 'connection_id': connection,
                            'channel_id': 'foreign' if wrong_identity else 'owned',
                            'format': 'ulaw', 'optimal_frame_size': 160})
        if wrong_identity:
            await ws.close()
            return ws
        await gate.wait()
        await ws.send_bytes(b'a' * 160)
        async for message in ws:
            if message.type == aiohttp.WSMsgType.TEXT:
                value = json.loads(message.data)
                received.append(value)
                if value['command'] == 'FLUSH_MEDIA':
                    await ws.close()
        return ws

    app = web.Application()
    app.router.add_get('/media/' + connection, media)
    server = TestServer(app)
    await server.start_server()
    async with aiohttp.ClientSession(auth=aiohttp.BasicAuth('ari', 'password')) as session:
        transport = AsteriskWebSocketMedia('owned', connection)
        try:
            if wrong_identity:
                with pytest.raises(ProviderError):
                    await transport.connect(session, str(server.make_url('')).replace('http:', 'ws:').rstrip('/'))
                return
            await transport.connect(session, str(server.make_url('')).replace('http:', 'ws:').rstrip('/'))
            transport.enable_input()
            gate.set()
            assert await asyncio.wait_for(transport.input.frame(), 1) == b'a' * 160
            await transport.flush()
            await asyncio.wait_for(transport.failed.wait(), 1)
            assert transport.error == 'media_eof'
            assert received == [{'command': 'FLUSH_MEDIA'}]
        finally:
            gate.set()
            await transport.close()
            await server.close()


@pytest.mark.asyncio
async def test_backpressure_does_not_block_caller_input_or_control_messages():
    connection = '00000000-0000-4000-8000-000000000002'
    sockets, received = [], []
    async def media(request):
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        sockets.append(ws)
        await ws.send_json({'event': 'MEDIA_START', 'connection_id': connection,
                            'channel_id': 'owned', 'format': 'ulaw', 'optimal_frame_size': 160})
        await ws.send_json({'event': 'MEDIA_XOFF', 'channel_id': 'owned'})
        async for message in ws:
            if message.type == aiohttp.WSMsgType.BINARY:
                received.append(message.data)
            elif message.type == aiohttp.WSMsgType.TEXT:
                command = json.loads(message.data)['command']
                if command == 'GET_STATUS':
                    await ws.send_json({'event': 'STATUS', 'channel_id': 'owned', 'queue_length': 0})
        return ws
    app = web.Application()
    app.router.add_get('/media/' + connection, media)
    server = TestServer(app)
    await server.start_server()
    async with aiohttp.ClientSession() as session:
        transport = AsteriskWebSocketMedia('owned', connection)
        task = None
        try:
            await transport.connect(session, str(server.make_url('')).replace('http:', 'ws:').rstrip('/'))
            transport.enable_input()
            await asyncio.sleep(.01)
            task = asyncio.create_task(transport.write(b'o' * 160))
            await sockets[0].send_bytes(b'i' * 160)
            assert await asyncio.wait_for(transport.input.frame(), 1) == b'i' * 160
            assert not task.done()
            await sockets[0].send_json({'event': 'MEDIA_XON', 'channel_id': 'owned'})
            await asyncio.wait_for(task, 1)
            async with asyncio.timeout(1):
                while not received:
                    await asyncio.sleep(.01)
            assert received == [b'o' * 160]
        finally:
            if task:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
            await transport.close()
            await server.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("language", ["en", "it"])
async def test_reason_question_uses_same_live_voice_and_requires_pbx_mark(monkeypatch, language):
    from voice_agent.providers.live_primary import OpenAILiveWebSocketSession
    monkeypatch.setattr(media_module, 'FRAME_SECONDS', .001)
    connection = '00000000-0000-4000-8000-000000000003'
    marked, ack = asyncio.Event(), asyncio.Event()
    received = bytearray()

    async def pbx(request):
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        await ws.send_json({'event': 'MEDIA_START', 'connection_id': connection, 'channel_id': 'caller-media',
                            'format': 'ulaw', 'optimal_frame_size': 160})
        async for message in ws:
            if message.type == aiohttp.WSMsgType.BINARY:
                received.extend(message.data)
            elif message.type == aiohttp.WSMsgType.TEXT:
                command = json.loads(message.data)
                if command['command'] == 'MARK_MEDIA':
                    await ws.send_json({'event': 'MEDIA_MARK_PROCESSED', 'channel_id': 'caller-media',
                                        'correlation_id': 'previous-playback'})
                    marked.set()
                    await ack.wait()
                    await ws.send_json({'event': 'MEDIA_MARK_PROCESSED', 'channel_id': 'caller-media',
                                        'correlation_id': command['correlation_id']})
        return ws

    app = web.Application()
    app.router.add_get('/media/' + connection, pbx)
    async with TestServer(app) as server, aiohttp.ClientSession() as session:
        media = AsteriskWebSocketMedia('caller-media', connection)
        provider = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
        bridge = AudioBridge(media, provider, lambda reason: pytest.fail(reason))
        await media.connect(session, str(server.make_url('')).replace('http:', 'ws:').rstrip('/'))
        spoken = b'\x80' * 1600 + PCMU_SILENCE * 50
        async def speak(kind, text):
            assert kind == 'commentary'
            assert ('Qual è il motivo della chiamata?' if language == 'it'
                    else 'What is the reason for your call?') in text
            await provider._handle({'type': 'session.output_transcript.delta', 'delta': 'Un momento.'})
            for _ in range(10):
                provider.audio_played(b'\x80' * 160)
            provider.audio_played(PCMU_SILENCE * 60)
        provider._append = AsyncMock(side_effect=speak)
        output = asyncio.create_task(bridge._pump_output())
        task = asyncio.create_task(bridge.play_reason_question(language))
        try:
            await asyncio.sleep(.1)
            assert not marked.is_set()
            question = 'Qual è il motivo della chiamata?' if language == 'it' else 'What is the reason for your call?'
            for delta in (question[:15], question[15:]):
                await provider._handle({'type': 'session.output_transcript.delta', 'delta': delta})
            await asyncio.sleep(.1)
            assert not marked.is_set()
            provider.audio.append(spoken)
            await asyncio.wait_for(marked.wait(), 2)
            provider._append.assert_awaited_once()
            assert received == spoken
            # Even a verbatim transcript, unrelated PBX speech and quiet, or
            # an acknowledgment from an earlier playback cannot arm a reminder.
            await provider._handle({'type': 'session.output_transcript.delta', 'delta': 'Qual è il motivo della chiamata?'})
            provider.audio_played(b'\x80' * 160)
            provider.audio_played(PCMU_SILENCE * 60)
            await asyncio.sleep(.01)
            assert not task.done()
            ack.set()
            assert await asyncio.wait_for(task, 1)
        finally:
            ack.set()
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            output.cancel()
            await asyncio.gather(output, return_exceptions=True)
            await media.close()
            await provider.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('cancel', [True, False])
async def test_congested_question_stops_without_a_playback_mark(monkeypatch, cancel):
    congested = asyncio.Event()
    release = asyncio.Event()
    async def question(instructions):
        bridge.output_skipped_frames += 1
        congested.set()
        await release.wait()
    media = SimpleNamespace(wait_for_playback=AsyncMock())
    bridge = AudioBridge(media, SimpleNamespace(ask_reason=question), None)
    task = asyncio.create_task(bridge.play_reason_question('it'))
    await asyncio.wait_for(congested.wait(), 1)
    if cancel:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    else:
        release.set()
        assert not await asyncio.wait_for(task, .5)
    media.wait_for_playback.assert_not_awaited()
    assert not bridge.playing_prompt


@pytest.mark.asyncio
async def test_output_skips_stale_frames_until_asterisk_recovers(monkeypatch):
    now = 10.0
    monkeypatch.setattr(media_module, 'time', SimpleNamespace(monotonic=lambda: now))
    media = AsteriskWebSocketMedia('owned', '00000000-0000-4000-8000-000000000003')
    media._ws = SimpleNamespace(closed=False, send_json=AsyncMock(), send_bytes=AsyncMock())
    media.ready.set()
    media.queue_frames = 6

    assert not await media.write(b'a' * 160)
    now += 1.9
    assert not await media.write(b'b' * 160)
    media.queue_frames = 0
    assert await media.write(b'c' * 160)
    media._ws.send_bytes.assert_awaited_once_with(b'c' * 160)
    assert media.output_bytes == 160

    media.queue_frames = 6
    assert not await media.write(b'd' * 160)
    now += 2.1
    with pytest.raises(ProviderError, match='media_backpressure'):
        await media.write(b'e' * 160)


@pytest.mark.asyncio
async def test_output_pump_only_counts_delivered_audio_and_reports_sustained_overload():
    frames = [bytes([value]) * 160 for value in range(3)]
    audio = AudioBuffer()
    audio.append(b''.join(frames))
    played, failed = [], []
    provider = SimpleNamespace(audio=audio, audio_played=played.append)
    media = SimpleNamespace(write=AsyncMock(side_effect=[False, True, ProviderError('media_backpressure')]))

    bridge = AudioBridge(media, provider, failed.append)
    await bridge._pump_output()

    assert played == [frames[1]]
    assert bridge.output_skipped_frames == 1
    assert failed == ['media_backpressure']


@pytest.mark.asyncio
async def test_input_cadence_keeps_up_with_continuous_realtime_audio(monkeypatch):
    # Deterministic 50 Hz source with 1 ms combined scheduler and send cost per frame.
    now = 0.
    sent = []
    async def sleep(delay):
        nonlocal now
        now += delay + .0005

    async def send(frame):
        nonlocal now
        sent.append(now)
        now += .0005

    async def frame(**kwargs):
        return PCMU_SILENCE if len(sent) < 100 else None

    monkeypatch.setattr(media_module, 'asyncio', SimpleNamespace(
        sleep=sleep, get_running_loop=lambda: SimpleNamespace(time=lambda: now),
        wait_for=asyncio.wait_for, CancelledError=asyncio.CancelledError, Lock=asyncio.Lock))
    media = SimpleNamespace(input=SimpleNamespace(frame=frame))
    await AudioBridge(media, SimpleNamespace(send_audio=send), pytest.fail)._pump_input()
    assert abs(sent[-1] - sent[0] - 99 * FRAME_SECONDS) < .002
    assert min(right-left for left, right in zip(sent, sent[1:])) >= FRAME_SECONDS / 1.2
