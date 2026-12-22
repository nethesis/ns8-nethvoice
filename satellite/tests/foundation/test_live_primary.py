import asyncio
import base64
import copy
import json

import pytest
from aiohttp import web
from aiohttp.test_utils import TestServer
from test_agent_models import snapshot
from voice_agent.providers.live_primary import OpenAILiveWebSocketSession
from voice_agent.providers.realtime import ProviderError


def test_only_public_attended_calls_suppress_the_generic_backend_acknowledgment():
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    profile = snapshot('gpt-live-1')['conversation']
    for attended in (True, False):
        config = session.configuration({**profile, '_attended_public': attended}, [])
        assert ('Briefly acknowledge a request' in config['instructions']) is not attended
        assert ('wait silently' in config['instructions']) is attended
        assert ('for every transfer or callback request' in config['instructions']) is attended
        assert ('supplies the reason' in config['instructions']) is attended
        assert ('a brief clarification' in config['instructions']) is not attended


@pytest.mark.asyncio
async def test_primary_start_real_identity_audio_tools_and_finalization():
    accepted, inputs, commands = [], [], []
    async def provider(request):
        assert request.headers['Authorization'] == 'Bearer synthetic'
        assert not request.query
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        async for message in ws:
            e = json.loads(message.data)
            commands.append(e['type'])
            if e['type'] == 'session.start':
                accepted.append(e['session'])
                await ws.send_json({'type': 'session.started', 'session': {'id': 'live_real'}})
                await ws.send_json({'type': 'session.output_audio.delta', 'delta': base64.b64encode(b'x' * 79).decode()})
                await ws.send_json({'type': 'session.output_audio.delta', 'delta': base64.b64encode(b'y' * 81).decode()})
            elif e['type'] == 'session.input_audio.append':
                inputs.append(base64.b64decode(e['audio']))
            elif e['type'] == 'session.commentary.append':
                await ws.send_json({'type': 'session.commentary.appended', 'client_event_id': e['event_id']})
            elif e['type'] == 'session.close':
                await ws.send_json({'type': 'session.closed', 'usage': {'seconds': 1.25}})
        return ws
    app = web.Application()
    app.router.add_get('/live', provider)
    server = TestServer(app)
    await server.start_server()
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    session.ws_base = str(server.make_url('/live')).replace('http:', 'ws:')
    profile = {**copy.deepcopy(snapshot('gpt-live-1')['conversation']), 'prompt': 'Synthetic voice prompt.',
               '_opening_instructions': 'Synthetic full opening.', '_routing_context': 'Approved context.'}
    try:
        assert await session.start(profile, []) == 'live_real'
        assert await asyncio.wait_for(session.audio.frame(), 1) == b'x' * 79 + b'y' * 81
        marks = session.startup_marks
        assert marks['ws_connect_begin'] <= marks['ws_connected'] <= marks['session_start_send_begin']
        assert marks['session_start_send_begin'] <= marks['session_start_sent']
        assert marks['session_start_send_begin'] <= marks['ready'] <= marks['packet']
        await session.send_audio(b'\xff' * 160)
        for _ in range(10):
            session.audio_played(bytes(160))
        await session.respond()
        assert accepted[0]['audio']['format'] == {'type': 'audio/pcmu', 'rate': 8000}
        assert accepted[0]['store'] is False and accepted[0]['model'] == 'gpt-live-1.1'
        assert 'Synthetic full opening.' in accepted[0]['input'][0]['content'][0]['text']
        assert 'Approved context.' in accepted[0]['delegation']['responses']['instructions']
        await session.close()
        assert inputs == [b'\xff' * 160]
        assert len(accepted[0]['input']) == 1
        assert commands.count('session.start') == 1
        assert 'session.commentary.append' not in commands
        assert session.usage_snapshot['final'] and session.usage_snapshot['seconds'] == 1.25
        assert not any(e['type'] == 'monitoring_gap' for e in session.drain_observations())
        assert session.audio.pending_bytes == 0
    finally:
        await session.close()
        await server.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('event', [
    {'type': 'session.started', 'session': {'id': 'untrusted/id'}},
    {'type': 'error', 'error': {'code': 'invalid_function_parameters', 'message': 'PRIVATE'}},
    None,
])
async def test_startup_failure_does_not_return_a_session_or_retain_audio(event):
    async def provider(request):
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        await ws.receive_json()
        if event is not None:
            await ws.send_json(event)
        await ws.close()
        return ws
    app = web.Application()
    app.router.add_get('/live', provider)
    server = TestServer(app)
    await server.start_server()
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    session.ws_base = str(server.make_url('/live')).replace('http:', 'ws:')
    try:
        with pytest.raises(ProviderError):
            await session.start(snapshot('gpt-live-1')['conversation'], [])
        assert not session._call
    finally:
        await session.close()
        await server.close()
    assert session.audio.pending_bytes == 0


@pytest.mark.asyncio
async def test_output_backpressure_and_late_audio_after_stop():
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    for encoded in ['malformed', base64.b64encode(bytes(16001)).decode()]:
        with pytest.raises(ProviderError):
            await session._handle({'type': 'session.output_audio.delta', 'delta': encoded})
    await session._handle({'type': 'session.output_audio.delta', 'delta': base64.b64encode(bytes(16000)).decode()})
    with pytest.raises(ProviderError):
        await session._handle({'type': 'session.output_audio.delta', 'delta': 'AA=='})
    session.stop_audio()
    await session._handle({'type': 'session.output_audio.delta', 'delta': 'AA=='})
    assert session.audio.pending_bytes == 0
    await session.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('burst', [True, False], ids=['queued-silence', 'late-packet'])
async def test_startup_audio_distinguishes_queued_silence_from_late_packet(burst):
    quiet = b'\xff' * 160
    speech = b'\x80' * 160
    release_speech = asyncio.Event()

    async def send_audio(ws, data):
        await ws.send_json({'type': 'session.output_audio.delta', 'delta': base64.b64encode(data).decode()})

    async def provider(request):
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        async for message in ws:
            kind = json.loads(message.data)['type']
            if kind == 'session.start':
                await ws.send_json({'type': 'session.started', 'session': {'id': 'live_test'}})
                if burst:
                    await send_audio(ws, quiet + speech)
                else:
                    await send_audio(ws, quiet)
                    await release_speech.wait()
                    await send_audio(ws, speech)
            elif kind == 'session.close':
                await ws.send_json({'type': 'session.closed'})
        return ws

    app = web.Application()
    app.router.add_get('/live', provider)
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    async with TestServer(app) as server:
        session.ws_base = str(server.make_url('/live')).replace('http:', 'ws:')
        try:
            await session.start(snapshot('gpt-live-1')['conversation'], [])
            assert await asyncio.wait_for(session.audio.frame(), 1) == quiet
            if not burst:
                assert 'signal' not in session.startup_marks
                await asyncio.sleep(.05)
                release_speech.set()
            assert await asyncio.wait_for(session.audio.frame(), 1) == speech
            assert sum(e['type'] == 'audio_signal' for e in session._queue._queue) == 1
            stats = session.startup_audio
            assert stats['leading_quiet_ms'] == 20
            assert stats['packets_to_signal'] == (1 if burst else 2)
            assert stats['queued_at_signal_ms'] == (40 if burst else 20)
            assert stats['leading_quiet_queued_ms'] == (20 if burst else 0)
            if burst:
                assert stats['max_packet_gap_ms'] == 0
            else:
                assert stats['max_packet_gap_ms'] >= 50
        finally:
            release_speech.set()
            await session.close()
    assert session.audio.pending_bytes == 0 and not session._signal_remainder


@pytest.mark.asyncio
async def test_consultation_continues_tool_and_waits_for_pbx_speech_then_quiet():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from voice_agent.media import AudioBridge, AudioBuffer
    from test_live import PrimaryLiveEmulator, TOOL
    from test_provider_emulators import eventually

    emulator = PrimaryLiveEmulator()
    server = TestServer(emulator.app)
    await server.start_server()
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    session.ws_base = str(server.make_url('/v1/live/sessions')).replace('http:', 'ws:')
    media = SimpleNamespace(input=AudioBuffer(), write=AsyncMock(), stop_input=lambda: None, flush=AsyncMock())
    bridge = AudioBridge(media, session, lambda code: pytest.fail(code))
    speech = None
    try:
        await session.start(snapshot('gpt-live-1')['conversation'], [TOOL])
        await emulator.tool(next(iter(session._wire_tools)))
        await eventually(lambda: 'c1' in session._invocations and session._responses['r1']['done'])
        await session.send_result('c1', {'outcome': 'consulting'})
        speech = asyncio.create_task(session.consultation_say('Check with the colleague, then pause.', response_id='r1'))
        await eventually(lambda: any(e['type'] == 'session.commentary.append' for e in emulator.received))
        commands = [e['type'] for e in emulator.received]
        assert commands.index('response.item.create') < commands.index('response.create') < commands.index('session.commentary.append')
        assert commands.count('response.create') == 1
        # Acknowledged context, received audio and queued silence prove no playback.
        for frame in (b'\xff' * 160, b'\x80' * 160, b'\xff' * 12800):
            await emulator.ws.send_json({'type': 'session.output_audio.delta', 'delta': base64.b64encode(frame).decode()})
        await eventually(lambda: session.audio.pending_bytes == 13120)
        assert not speech.done()
        bridge.start()
        await asyncio.wait_for(speech, 2)
        # Continuous silent output need not stop or empty its queue to complete.
        assert session.audio.pending_bytes > 0
        assert media.write.await_count >= 52
    finally:
        if speech:
            speech.cancel()
            await asyncio.gather(speech, return_exceptions=True)
        await bridge.stop()
        await session.close()
        await server.close()


@pytest.mark.asyncio
async def test_live_hold_waits_for_current_acknowledgment_without_repeating_it():
    from unittest.mock import AsyncMock

    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    session._send = AsyncMock()
    session._append = AsyncMock()
    session._profile = {'_attended_public': True}
    voice, silence = b'\x80' * 160, b'\xff' * 160
    await session.send_audio(voice)
    for delta in ('Un mo', 'mento.'):
        await session._handle({'type': 'session.output_transcript.delta', 'delta': delta})
    for _ in range(12):
        session.audio_played(voice)
    hold = asyncio.create_task(session.consultation_say('Please hold.', hold=True))
    await asyncio.sleep(.06)
    assert not hold.done()
    for _ in range(50):
        session.audio_played(silence)
    await asyncio.wait_for(hold, .5)
    session._append.assert_not_awaited()

    async def played(*args):
        session.audio_played(voice)
        for _ in range(50):
            session.audio_played(silence)

    session._append.side_effect = played
    # A decision must still be spoken even if no new caller audio has arrived.
    await session.consultation_say('Relay the message.', {'message': 'Call tomorrow.'})
    assert session._append.await_count == 1
    # A later request resets playback evidence. Unrelated speech is insufficient.
    await session.send_audio(voice)
    await session._handle({'type': 'session.output_transcript.delta', 'delta': 'Certo.'})
    for _ in range(12):
        session.audio_played(voice)
    await asyncio.wait_for(session.consultation_say('Please hold.', hold=True), 1)
    session._append.assert_awaited_with('commentary', 'Please hold.')


@pytest.mark.asyncio
async def test_live_clarification_translates_trusted_tool_reference_only():
    from unittest.mock import AsyncMock
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    session._wire_tools = {'nv_live_example': 'nv_consultation_answer_v1'}
    async def play(*args):
        session._played_speech_sequence = 1
        session._played_quiet_bytes = 8000
    session._append = AsyncMock(side_effect=play)
    await session.consultation_say('Submit using nv_consultation_answer_v1.',
                                   {'question': 'What is nv_consultation_answer_v1?'})
    content = session._append.await_args.args[1]
    assert content.startswith('Submit using nv_live_example.')
    assert 'What is nv_consultation_answer_v1?' in content


@pytest.mark.asyncio
async def test_consultation_ack_is_correlated_and_close_wakes_playback_wait():
    from unittest.mock import AsyncMock
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    session._send = AsyncMock()
    task = asyncio.create_task(session.consultation_say('Check with the colleague.'))
    try:
        await asyncio.sleep(0)
        command = session._send.await_args.args[0]
        await session._handle({'type': 'session.commentary.appended', 'client_event_id': 'foreign'})
        assert not task.done() and not session._acks[command['event_id']][1].done()
        await session._handle({'type': 'session.commentary.appended', 'client_event_id': command['event_id']})
        await asyncio.sleep(0)
        assert not task.done()  # Ack is not a spoken announcement.
        session._closed_event.set()
        with pytest.raises(ProviderError, match='provider_disconnected'):
            await asyncio.wait_for(task, .5)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_consultation_rejected_append_fails_without_waiting_for_speech():
    from unittest.mock import AsyncMock
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    session._send = AsyncMock()
    task = asyncio.create_task(session.consultation_say('Check with the colleague.'))
    await asyncio.sleep(0)
    command = session._send.await_args.args[0]
    await session._handle({'type': 'error', 'error': {'client_event_id': command['event_id'], 'message': 'PRIVATE'}})
    with pytest.raises(ProviderError, match='command rejected'):
        await asyncio.wait_for(task, .5)
    assert not any(event.get('type') == 'error' for event in session._queue._queue)


@pytest.mark.asyncio
@pytest.mark.parametrize('tool', ['nv_consultation_request_reason_v1', 'nv_consultation_retry_v1'])
async def test_caller_continues_during_consultation_decision(tool):
    from unittest.mock import AsyncMock
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    session._send = AsyncMock()
    session._wire_tools['wire'] = tool
    try:
        await session._response_event({'type': 'response.created', 'response_id': 'r1'}, 'd1')
        await session.send_audio(b'\x80' * 160)
        await session._response_event({'type': 'response.output_item.done', 'response_id': 'r1',
            'item': {'type': 'function_call', 'call_id': 'c1', 'arguments': '{}', 'name': 'wire'}}, 'd1')
        output = session._send.await_args.args[0]['item']['output']
        assert json.loads(output)['outcome'] == 'caller_continued'
        assert not session._responses['r1']['dispatched']
        await session._response_event({'type': 'response.completed', 'response_id': 'r1'}, 'd1')
        assert session._send.await_args.args[0]['type'] == 'response.create'
    finally:
        await session.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('new_turn, attended, deferred', [
    (True, True, True), (False, True, False), (True, False, False),
])
async def test_transfer_decision_observes_new_attended_caller_turn(new_turn, attended, deferred):
    from unittest.mock import AsyncMock
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    session._send = AsyncMock()
    session._wire_tools['transfer'] = 'nv_pbx_transfer_v3'
    session._profile = {'language': 'fr', '_attended_public': attended}
    try:
        if not new_turn:
            await session.send_audio(b'\x80' * 160)
        await session._response_event({'type': 'response.created', 'response_id': 'r1'}, 'd1')
        await session.send_audio(b'\x80' * 160)
        await session._response_event({'type': 'response.output_item.done', 'response_id': 'r1',
            'item': {'type': 'function_call', 'call_id': 'c1', 'arguments': '{"destination_id":"extension:203"}',
                     'name': 'transfer'}}, 'd1')
        assert session._responses['r1']['dispatched'] == (not deferred)
        if deferred:
            assert json.loads(session._send.await_args.args[0]['item']['output'])['outcome'] == 'caller_continued'
            await session._response_event({'type': 'response.completed', 'response_id': 'r1'}, 'd1')
            assert session._send.await_args.args[0]['type'] == 'response.create'
    finally:
        await session.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('next_tool', ['transfer', 'reason'])
async def test_live_attended_lookup_keeps_turn_across_its_delegation_continuation(next_tool):
    from unittest.mock import AsyncMock
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    session._send = AsyncMock()
    session._profile = {'language': 'de' if next_tool == 'transfer' else 'it', '_attended_public': True}
    session._wire_tools = {'lookup': 'nv_pbx_find_destinations_v1', 'transfer': 'nv_pbx_transfer_v3',
                           'reason': 'nv_consultation_request_reason_v1'}

    async def create(response, delegation):
        await session._response_event({'type': 'response.created', 'response_id': response}, delegation)

    async def tool(response, delegation, name):
        await session._response_event({'type': 'response.output_item.done', 'response_id': response,
            'item': {'type': 'function_call', 'call_id': response, 'name': name,
                     'arguments': '{"destination_id":"extension:203","reason":"old"}'
                                  if name == 'transfer' else '{}'}}, delegation)

    try:
        await create('lookup1', 'D')
        await tool('lookup1', 'D', 'lookup')
        await session.send_audio(b'\x80' * 160)
        await session._response_event({'type': 'response.completed', 'response_id': 'lookup1'}, 'D')
        await session.send_result('lookup1', {'destinations': []})
        await session.respond(response_id='lookup1')

        # Another delegation must never acquire D's lookup context.
        await create('separate', 'other')
        await tool('separate', 'other', 'transfer')
        assert session._responses['separate']['dispatched']

        await create('old-transfer', 'D')
        await tool('old-transfer', 'D', next_tool)
        assert not session._responses['old-transfer']['dispatched']
        result = json.loads(session._send.await_args.args[0]['item']['output'])
        assert result['outcome'] == 'caller_continued'
        await session._response_event({'type': 'response.completed', 'response_id': 'old-transfer'}, 'D')
        await create('revised-transfer', 'D')
        await tool('revised-transfer', 'D', 'transfer')
        assert session._responses['revised-transfer']['dispatched']
    finally:
        await session.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('after_lookup', [False, True])
async def test_c0_search_from_superseded_live_turn_is_not_dispatched(after_lookup):
    from unittest.mock import AsyncMock

    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    session._send = AsyncMock()
    session._wire_tools['search'] = 'nv_c0_search_v1'

    async def create(response, delegation):
        await session._response_event({'type': 'response.created', 'response_id': response}, delegation)

    async def search(response, delegation):
        await session._response_event({
            'type': 'response.output_item.done', 'response_id': response,
            'item': {'type': 'function_call', 'call_id': response, 'name': 'search',
                     'arguments': '{"query":"Opening hours"}'},
        }, delegation)

    try:
        if after_lookup:
            await create('first', 'old')
            await search('first', 'old')
            assert session._responses['first']['dispatched']
            await session.send_result('first', {'passages': []})
            await session._response_event({'type': 'response.completed', 'response_id': 'first'}, 'old')
            await session.respond(response_id='first')
        else:
            await create('delayed', 'old')
        await session.send_audio(b'\x80' * 160)
        if after_lookup:
            await create('delayed', 'old')
        await search('delayed', 'old')
        assert json.loads(session._send.await_args.args[0]['item']['output'])['outcome'] == 'caller_continued'
        assert not session._responses['delayed']['dispatched']

        await create('current', 'new')
        await search('current', 'new')
        invocations = [event['invocation_id'] for event in session._queue._queue if event['type'] == 'tool_call']
        assert invocations == (['first', 'current'] if after_lookup else ['current'])
    finally:
        await session.close()


@pytest.mark.asyncio
async def test_silent_or_buffered_output_does_not_confirm_greeting():
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    session.greeting_timeout = .01
    await session._handle({'type': 'session.output_audio.delta',
                           'delta': base64.b64encode(bytes(1600)).decode()})
    session.audio_played(b'\xff' * 160)
    with pytest.raises(TimeoutError):
        await session.respond()
    assert 'playback' not in session.startup_marks
    await session.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('playback', [True, False])
async def test_silent_private_greeting_activates_once_within_playback_deadline(playback):
    from test_live import PrimaryLiveEmulator
    from test_provider_emulators import eventually

    emulator = PrimaryLiveEmulator()
    server = TestServer(emulator.app)
    await server.start_server()
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    session.ws_base = str(server.make_url('/v1/live/sessions')).replace('http:', 'ws:')
    session.private_greeting_activation_delay = .02
    session.greeting_timeout = .2
    profile = {**snapshot('gpt-live-1')['conversation'], '_private_consultation': True,
               '_opening_instructions': 'Explain the synthetic consultation reason, then ask for consent.'}
    greeting = None
    try:
        await session.start(profile, [])
        await session.send_audio(b'\xff' * 160)
        greeting = asyncio.create_task(session.respond())
        appends = lambda: [e for e in emulator.received if e['type'] == 'session.commentary.append']
        await eventually(appends)
        assert not greeting.done()
        assert 'Explain the synthetic consultation reason' in appends()[0]['content']
        if playback:
            for _ in range(10):
                session.audio_played(b'\x80' * 160)
            await asyncio.wait_for(greeting, .5)
        else:
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(greeting, .5)
        assert len(appends()) == 1
        assert session.startup_marks['activation'] >= session.startup_marks['ready']
    finally:
        if greeting is not None:
            greeting.cancel()
            await asyncio.gather(greeting, return_exceptions=True)
        await session.close()
        await server.close()


@pytest.mark.asyncio
async def test_voice_at_deadline_can_finish_but_partial_voice_still_times_out():
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    session.greeting_timeout = .02
    session.greeting_confirmation = .2
    greeting = asyncio.create_task(session.respond())
    await asyncio.sleep(.01)
    session.audio_played(bytes(160))
    await asyncio.sleep(.025)
    assert not greeting.done()
    for _ in range(9):
        session.audio_played(bytes(160))
    await greeting
    await session.close()

    silent = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    silent.greeting_timeout = silent.greeting_confirmation = .01
    silent.audio_played(bytes(160))
    with pytest.raises(TimeoutError):
        await silent.respond()
    await silent.close()


@pytest.mark.asyncio
async def test_early_caller_can_finish_before_model_answers_without_replaying_opening():
    from unittest.mock import AsyncMock
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    session._send = AsyncMock()
    session.greeting_timeout = .3
    greeting = asyncio.create_task(session.respond())
    for _ in range(14):
        await session.send_audio(bytes(160))
        await asyncio.sleep(.02)
    await asyncio.sleep(.06)
    assert not greeting.done()
    for _ in range(10):
        session.audio_played(bytes(160))
    await greeting
    assert all(call.args[0]['type'] == 'session.input_audio.append'
               for call in session._send.await_args_list)
    await session.close()


@pytest.mark.asyncio
async def test_continuous_caller_noise_cannot_hold_a_silent_provider_open():
    from unittest.mock import AsyncMock
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    session._send = AsyncMock()
    session.greeting_timeout = .3
    async def noise():
        while True:
            await session.send_audio(bytes(160))
            await asyncio.sleep(.02)
    task = asyncio.create_task(noise())
    try:
        greeting = asyncio.create_task(session.respond())
        done, _ = await asyncio.wait([greeting], timeout=.8)
        assert greeting in done
        with pytest.raises(TimeoutError):
            await greeting
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await session.close()


@pytest.mark.asyncio
async def test_primary_ari_media_error_retains_pbx_failure_stage(caplog):
    from unittest.mock import AsyncMock

    from test_provider_emulators import eventually
    from test_runtime import admit, fixtures
    from voice_agent.ari import AriHTTPError
    from voice_agent.tools import DEFINITIONS

    runtime, storage, controller, _ = fixtures()
    storage.snapshot.return_value = snapshot('gpt-live-1')
    storage.tools.return_value = DEFINITIONS
    controller.create_media_channel.side_effect = AriHTTPError('POST', '/channels/externalMedia', 409)
    runtime.finish = AsyncMock(wraps=runtime.finish)
    call = await admit(runtime)
    await eventually(lambda: call.terminal)
    runtime.finish.assert_awaited_once_with(call, 'fallback', 'media_prepare_failed', fallback=True)
    assert 'phase=media_prepare step=create_channel http_status=409' in caplog.text
    assert 'provider_http_409' not in caplog.text
