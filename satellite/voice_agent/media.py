"""Private Asterisk PCMU media, bounded independently of provider JSON/events."""
import asyncio
import json
import logging
import re
import time
import uuid
from pathlib import Path

import aiohttp

from .providers.realtime import ProviderError

LOG = logging.getLogger(__name__)

FRAME_BYTES = 160
FRAME_SECONDS = .02
PCMU_SILENCE = b'\xff' * FRAME_BYTES
MAX_AUDIO_BYTES = 16000  # Two seconds of PCMU/8000, never an unbounded queue.
MAX_INPUT_BACKLOG_FRAMES = 5
MAX_OUTPUT_QUEUE_FRAMES = 5
OUTPUT_BACKPRESSURE_TIMEOUT = 2


class AudioBuffer:
    def __init__(self, source='audio'):
        self.source = source
        self._data = bytearray()
        self._available = asyncio.Event()
        self._closed = False

    @property
    def pending_bytes(self):
        return len(self._data)

    def append(self, data):
        if self._closed:
            return
        if not isinstance(data, bytes) or not data or len(self._data) + len(data) > MAX_AUDIO_BYTES:
            LOG.warning('Live media backpressure source=%s pending_bytes=%d incoming_bytes=%d',
                        self.source, len(self._data), len(data) if isinstance(data, bytes) else 0)
            raise ProviderError('media_backpressure')
        self._data.extend(data)
        self._available.set()

    async def frame(self, *, deadline=None, max_frames=None):
        """Return a full frame, None at EOF, or empty bytes at the idle deadline."""
        while not self._closed:
            if len(self._data) >= FRAME_BYTES:
                if max_frames is not None:
                    # Trim whole stale frames and preserve a trailing fragment.
                    excess = len(self._data) // FRAME_BYTES - max_frames
                    if excess > 0:
                        del self._data[:excess * FRAME_BYTES]
                data = bytes(self._data[:FRAME_BYTES])
                del self._data[:FRAME_BYTES]
                return data
            self._available.clear()
            try:
                async with asyncio.timeout_at(deadline):
                    await self._available.wait()
            except TimeoutError:
                # A real frame or EOF may have arrived on the same loop tick.
                if not self._closed and len(self._data) < FRAME_BYTES:
                    return b''
        return None

    def clear(self):
        self._data.clear()

    def close(self):
        self._closed = True
        self.clear()
        self._available.set()


class AsteriskWebSocketMedia:
    def __init__(self, channel_id, connection_id):
        if not re.fullmatch(r'[a-fA-F0-9-]{36}', connection_id):
            raise ProviderError('media_identity_invalid')
        self.channel_id, self.connection_id = channel_id, connection_id
        self.input = AudioBuffer('asterisk_input')
        self.ready, self.failed = asyncio.Event(), asyncio.Event()
        self.writable = asyncio.Event()
        self.writable.set()
        self.error = None
        self._ws = self._reader = None
        self._closed = self._input_enabled = False
        self._status_at = 0.0
        self._output_stalled_at = None
        self.queue_frames = 0
        self.input_bytes = self.output_bytes = 0
        self.playback_mark = None

    async def connect(self, session, base_url):
        try:
            self._ws = await session.ws_connect(base_url + '/media/' + self.connection_id,
                                                heartbeat=10, max_msg_size=65500)
            self._reader = asyncio.create_task(self._read())
            await asyncio.wait_for(self.ready.wait(), 5)
            if self.error:
                raise ProviderError(self.error)
        except BaseException:
            await self.close()
            raise
        return self

    def enable_input(self):
        self._input_enabled = True

    def stop_input(self):
        self._input_enabled = False
        self.input.close()

    def _fail(self, code):
        if not self._closed:
            self.error = code
            self.failed.set()
            self.ready.set()
            self.input.close()

    async def _read(self):
        try:
            async for message in self._ws:
                if message.type == aiohttp.WSMsgType.BINARY:
                    if not self.ready.is_set():
                        raise ProviderError('media_identity_invalid')
                    if self._input_enabled:
                        self.input.append(message.data)
                        self.input_bytes += len(message.data)
                elif message.type == aiohttp.WSMsgType.TEXT:
                    event = json.loads(message.data)
                    if not isinstance(event, dict):
                        raise ProviderError('media_identity_invalid')
                    if event.get('channel_id', self.channel_id) != self.channel_id:
                        raise ProviderError('media_identity_invalid')
                    kind = event.get('event')
                    if kind == 'MEDIA_START':
                        if (self.ready.is_set() or event.get('channel_id') != self.channel_id
                                or event.get('connection_id') != self.connection_id
                                or event.get('format') != 'ulaw' or event.get('optimal_frame_size') != FRAME_BYTES):
                            raise ProviderError('media_identity_invalid')
                        self.ready.set()
                    elif kind == 'MEDIA_XOFF':
                        self.writable.clear()
                    elif kind == 'MEDIA_XON':
                        self.writable.set()
                    elif kind == 'MEDIA_MARK_PROCESSED' and self.playback_mark:
                        mark_id, processed = self.playback_mark
                        if event.get('channel_id') == self.channel_id and event.get('correlation_id') == mark_id:
                            processed.set()
                    elif kind == 'STATUS':
                        frames = event.get('queue_length')
                        if type(frames) is not int or not 0 <= frames <= 1000:
                            raise ProviderError('media_identity_invalid')
                        self.queue_frames = frames
                        self._status_at = time.monotonic()
                    # DTMF is intentionally not a tool/routing command.
            self._fail('media_eof')
        except asyncio.CancelledError:
            raise
        except Exception as error:
            self._fail(error.args[0] if isinstance(error, ProviderError) else 'media_transport_failed')

    async def command(self, name, **parameters):
        if self._ws is None or self._ws.closed:
            raise ProviderError('media_eof')
        await asyncio.wait_for(self._ws.send_json({'command': name, **parameters}), 2)

    async def wait_for_playback(self):
        mark = uuid.uuid4().hex
        processed = asyncio.Event()
        self.playback_mark = (mark, processed)
        try:
            await self.command('MARK_MEDIA', correlation_id=mark)
            await asyncio.wait_for(processed.wait(), OUTPUT_BACKPRESSURE_TIMEOUT)
        finally:
            self.playback_mark = None

    async def write(self, frame) -> bool:
        if len(frame) != FRAME_BYTES or not self.ready.is_set() or self.error:
            raise ProviderError(self.error or 'media_identity_invalid')
        try:
            await asyncio.wait_for(self.writable.wait(), OUTPUT_BACKPRESSURE_TIMEOUT)
        except TimeoutError:
            LOG.warning('Live media backpressure source=asterisk_xoff queue_frames=%d', self.queue_frames)
            raise ProviderError('media_backpressure') from None
        # Monitor the driver's queue as well as our application buffer. XOFF's
        # default threshold is many seconds, too late for conversational audio.
        if time.monotonic() - self._status_at >= .1:
            await self.command('GET_STATUS')
            self._status_at = time.monotonic()
        if self.error:
            raise ProviderError(self.error)
        if self.queue_frames > MAX_OUTPUT_QUEUE_FRAMES:
            now = time.monotonic()
            if self._output_stalled_at is None:
                self._output_stalled_at = now
            elif now - self._output_stalled_at >= OUTPUT_BACKPRESSURE_TIMEOUT:
                LOG.warning('Live media backpressure source=asterisk_playback queue_frames=%d', self.queue_frames)
                raise ProviderError('media_backpressure')
            # Skip this frame instead of queuing stale speech during a short stall.
            return False
        await asyncio.wait_for(self._ws.send_bytes(frame), 2)
        self._output_stalled_at = None
        self.output_bytes += len(frame)
        return True

    async def flush(self):
        self.stop_input()
        if self._ws is not None and not self._ws.closed:
            await self.command('FLUSH_MEDIA')

    async def close(self):
        if self._closed:
            return
        self._closed = True
        self.stop_input()
        if self._reader and self._reader is not asyncio.current_task():
            self._reader.cancel()
            await asyncio.gather(self._reader, return_exceptions=True)
        if self._ws is not None:
            await self._ws.close()


class AudioBridge:
    def __init__(self, media, provider, failure):
        self.media, self.provider, self.failure = media, provider, failure
        self.tasks = []
        self.stopped = False
        self.input_real_frames = self.input_silence_frames = 0
        self.output_skipped_frames = 0
        self.max_input_gap_ms = self.max_real_input_gap_ms = 0
        self.output_lock = asyncio.Lock()
        self.playing_prompt = False

    def start(self):
        self.tasks = [asyncio.create_task(self._pump_input()), asyncio.create_task(self._pump_output())]

    async def _pump_input(self):
        clock = asyncio.get_running_loop().time
        last_sent = last_real = clock()
        deadline = last_sent + FRAME_SECONDS
        try:
            while not self.stopped:
                await asyncio.sleep(max(0, deadline - clock()))
                frame = await self.media.input.frame(deadline=deadline, max_frames=MAX_INPUT_BACKLOG_FRAMES)
                if frame is None or self.stopped:
                    return
                await asyncio.wait_for(self.provider.send_audio(frame or PCMU_SILENCE), 2)
                now = clock()
                self.max_input_gap_ms = max(self.max_input_gap_ms, round((now - last_sent) * 1000))
                self.max_real_input_gap_ms = max(self.max_real_input_gap_ms, round((now - last_real) * 1000))
                # Keep the 50 Hz clock across normal send/wakeup overhead. After a
                # stall, restart the cadence so buffered frames cannot burst above 1.2x.
                if (not self.input_real_frames and not self.input_silence_frames
                        or deadline + FRAME_SECONDS - now < FRAME_SECONDS / 1.2):
                    deadline = now
                deadline += FRAME_SECONDS
                last_sent = now
                if frame:
                    last_real = now
                    self.input_real_frames += 1
                else:
                    self.input_silence_frames += 1
        except asyncio.CancelledError:
            raise
        except Exception:
            if not self.stopped:
                self.failure('media_transport_failed')

    async def _pump_output(self):
        try:
            deadline = time.monotonic()
            while not self.stopped:
                frame = await self.provider.audio.frame()
                if frame is None:
                    return
                await asyncio.sleep(max(0, deadline - time.monotonic()))
                if self.stopped:
                    return
                if not self.playing_prompt:
                    async with self.output_lock:
                        sent = await self.media.write(frame)
                        if not sent:
                            self.output_skipped_frames += 1
                        elif hasattr(self.provider, 'audio_played'):
                            self.provider.audio_played(frame)
                deadline = max(deadline + FRAME_SECONDS, time.monotonic())
        except asyncio.CancelledError:
            raise
        except Exception as error:
            if not self.stopped:
                overloaded = isinstance(error, ProviderError) and str(error) == 'media_backpressure'
                self.failure('media_backpressure' if overloaded else 'media_transport_failed')

    async def play_reason_question(self, language):
        if language not in ('en', 'it'):
            return False
        path = Path(__file__).with_name('prompts') / (language + '-reason.ulaw')
        audio = await asyncio.to_thread(path.read_bytes)
        if self.stopped or self.playing_prompt or not audio or len(audio) % FRAME_BYTES:
            return False
        self.playing_prompt = True
        try:
            # Keep pumping incoming caller audio and consume provider output.
            # Only these fixed question frames reach the mark on this channel.
            budget = len(audio) // FRAME_BYTES * FRAME_SECONDS + OUTPUT_BACKPRESSURE_TIMEOUT
            async with asyncio.timeout(budget), self.output_lock:
                pos = 0
                while pos < len(audio) and not self.stopped:
                    # A short full queue can skip live audio. Retry this exact
                    # prompt frame before advancing, within one playback budget.
                    if await self.media.write(audio[pos:pos + FRAME_BYTES]):
                        pos += FRAME_BYTES
                    await asyncio.sleep(FRAME_SECONDS)
                if self.stopped:
                    return False
                await self.media.wait_for_playback()
                return True
        except TimeoutError:
            return False
        finally:
            self.playing_prompt = False

    async def stop(self):
        if self.stopped:
            return
        self.stopped = True
        self.media.stop_input()
        self.provider.stop_audio()
        for task in self.tasks:
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)
        await self.media.flush()
