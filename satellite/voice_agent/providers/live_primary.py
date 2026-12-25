"""GPT-Live primary audio WebSocket; no provider SIP or webhook lifecycle."""
import asyncio
import base64
import logging
import re
import time

import aiohttp

from .live import LiveAcknowledgmentTimeout, OpenAILiveAdapter
from .realtime import ProviderError
from ..media import AudioBuffer, FRAME_BYTES, FRAME_SECONDS, MAX_AUDIO_BYTES


LOG = logging.getLogger(__name__)
FRAME_MS = round(FRAME_SECONDS * 1000)
# Recognize a wait request across provider output fragments. Keep only a
# matching prefix of a known phrase, never a caller or assistant transcript.
HOLD_PHRASES = ('un momento', 'un attimo', 'in linea', 'in attesa', 'attenda', 'attendi',
                'please hold', 'please wait', 'one moment', 'just a moment', 'on the line')
HOLD_PREFIXES = sorted({phrase[:n] for phrase in HOLD_PHRASES for n in range(1, len(phrase))},
                       key=len, reverse=True)


def _pcmu_power(value):
    value = ~value & 255
    magnitude = (((value & 15) << 3) + 132) << ((value & 112) >> 4)
    return (magnitude - 132) ** 2


PCMU_POWER = tuple(_pcmu_power(value) for value in range(256))


class OpenAILiveWebSocketSession(OpenAILiveAdapter):
    close_timeout = 15
    primary_audio = True
    greeting_timeout = 10.0
    reason_backend_timeout = 10.0
    greeting_confirmation = .2
    private_greeting_activation_delay = 3.0

    def __init__(self, binding, *, session=None):
        super().__init__(binding, session=session)
        self.audio = AudioBuffer('provider_output')
        self._audio_enabled = True
        self._output_observed = False
        self._close_requested = False
        self._startup_error = False
        self._signal_observed = False
        self._signal_remainder = bytearray()
        self.startup_marks = {}
        self.startup_audio = {'packets_to_signal': 0, 'max_packet_gap_ms': 0, 'leading_quiet_ms': 0}
        self._last_startup_packet = None
        self._greeting_played = asyncio.Event()
        self._speech_at_caller_input = None
        self._hold_prefix = ''
        self._hold_cue = False
        self._reason_phrase = ''
        self._reason_prefix = ''
        self._reason_cue = False
        self._reason_baseline = 0
        self._caller_onset = None
        self._last_caller_voice = None
        self._greeting_interruption = None

    async def start(self, profile, tools):
        configuration = self.configuration(profile, tools)
        configuration.pop('type')
        configuration['audio']['format'] = {'type': 'audio/pcmu', 'rate': 8000}
        self._ready.clear()
        try:
            client = await self._client()
            self.startup_marks['ws_connect_begin'] = time.monotonic()
            self._ws = await client.ws_connect(self.ws_base, headers=self._headers,
                heartbeat=20, max_msg_size=512 * 1024)
            self.startup_marks['ws_connected'] = time.monotonic()
        except aiohttp.WSServerHandshakeError as exc:
            error = ProviderError('provider primary handshake rejected')
            error.http_status = exc.status
            raise error from None
        self._reader_task = asyncio.create_task(self._read_events())
        self.startup_marks['session_start_send_begin'] = time.monotonic()
        await self._send({'type': 'session.start', 'session': configuration})
        self.startup_marks['session_start_sent'] = time.monotonic()
        await asyncio.wait_for(self._ready.wait(), 15)
        if self._closed or not self._call or self._closed_event.is_set() or self._startup_error:
            raise ProviderError('provider_live_error')
        return self._call

    async def _handle(self, raw):
        kind = raw.get('type')
        if kind == 'session.started':
            session = raw.get('session') or {}
            value = session.get('id')
            if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', value):
                raise ProviderError('provider_live_error')
            if self._call is not None and self._call != value:
                raise ProviderError('provider_live_error')
            self.startup_marks.setdefault('ready', time.monotonic())
            self._call = value
            self._ready.set()
        elif kind == 'session.output_audio.delta':
            if not self._audio_enabled:
                return
            arrived = time.monotonic() if not self._signal_observed else None
            encoded = raw.get('delta')
            if not isinstance(encoded, str) or not 0 < len(encoded) <= ((MAX_AUDIO_BYTES + 2) // 3) * 4:
                LOG.warning('Live media backpressure source=provider_delta encoded_bytes=%d',
                            len(encoded) if isinstance(encoded, str) else 0)
                raise ProviderError('media_backpressure')
            try:
                data = base64.b64decode(encoded, validate=True)
            except ValueError:
                raise ProviderError('provider_live_error') from None
            self.audio.append(data)
            queued = self.audio.pending_bytes if not self._signal_observed else 0
            if not self._output_observed:
                self._output_observed = True
                self.startup_marks['packet'] = arrived
                await self._emit({'type': 'audio_started', '_observed_at': self.startup_marks['packet']})
            if not self._signal_observed:
                # One content-free onset marker distinguishes generated silence
                # from signal. Discard samples immediately; never infer words or
                # pretend the local observation is a provider timestamp.
                stats = self.startup_audio
                stats['packets_to_signal'] += 1
                if self._last_startup_packet is not None:
                    gap = round((arrived - self._last_startup_packet) * 1000)
                    stats['max_packet_gap_ms'] = max(stats['max_packet_gap_ms'], gap)
                self._last_startup_packet = arrived
                self._signal_remainder.extend(data)
                while len(self._signal_remainder) >= FRAME_BYTES:
                    frame = self._signal_remainder[:FRAME_BYTES]
                    del self._signal_remainder[:FRAME_BYTES]
                    if sum(PCMU_POWER[v] for v in frame) >= FRAME_BYTES * 200 ** 2:
                        # The FIFO holds the tail of the stream. Subtract the
                        # onset frame and its suffix to find queued leading audio.
                        quiet = max(0, queued - FRAME_BYTES - len(self._signal_remainder))
                        stats['queued_at_signal_ms'] = queued * FRAME_MS // FRAME_BYTES
                        stats['leading_quiet_queued_ms'] = quiet * FRAME_MS // FRAME_BYTES
                        self._signal_observed = True
                        self._signal_remainder.clear()
                        self.startup_marks['signal'] = arrived
                        await self._emit({'type': 'audio_signal', '_observed_at': self.startup_marks['signal']})
                        break
                    stats['leading_quiet_ms'] += FRAME_MS
        else:
            if kind == 'session.output_transcript.delta':
                delta = raw.get('delta')
                if isinstance(delta, str) and len(delta) <= 16384:
                    self._observe_cues(delta.casefold())
            await super()._handle(raw)
            if kind == 'session.closed' or (kind == 'error' and self._call is None):
                self._startup_error = True
                # Wake startup immediately on failure, rather than charging for
                # a session until its readiness deadline expires.
                self._ready.set()

    def _observe_cues(self, delta):
        if self._reason_phrase and not self._reason_cue:
            fragment = self._reason_prefix + delta
            phrase = self._reason_phrase
            self._reason_cue = phrase in fragment
            self._reason_prefix = next((phrase[:n] for n in range(len(phrase)-1, 0, -1)
                                        if fragment.endswith(phrase[:n])), '')
        if (self._speech_at_caller_input is not None and (self._profile or {}).get('_attended_public')
                and not self._hold_cue):
            fragment = self._hold_prefix + delta
            self._hold_cue = any(phrase in fragment for phrase in HOLD_PHRASES)
            self._hold_prefix = next((p for p in HOLD_PREFIXES if fragment.endswith(p)), '')

    async def recover_reason_reply(self, requested_turn, quiet, waiting):
        # Input activity can span many frames and pauses. Never run this timer
        # on the media writer or infer confirmation from the presence of speech.
        # Steady line noise must not postpone recovery indefinitely.
        quiet_limit = time.monotonic() + 2 * quiet
        start_deadline = None
        while (waiting() and self._audio_enabled and not self._closed and not self._closed_event.is_set()
               and self._backend_turn <= requested_turn):
            remaining = min(quiet_limit, self._consultation_input_at + quiet) - time.monotonic()
            if remaining > 0:
                await asyncio.sleep(remaining)
                continue
            # The question itself may still be starting or finishing. Recheck
            # caller activity and normal delegation after earlier work drains.
            if self._respond_lock.locked() or any(not r['done'] or r['pending'] for r in self._responses.values()):
                await asyncio.sleep(.05)
                continue
            if any(turn >= requested_turn for turn, _ in self._continuations.values()):
                # Don't overlap a create already on the wire. Apply the same
                # start timeout if the provider never acknowledges it.
                if start_deadline is None:
                    start_deadline = time.monotonic() + self.reason_backend_timeout
                if time.monotonic() >= start_deadline:
                    raise TimeoutError
                await asyncio.sleep(.05)
                continue
            # Use the session's managed conversation and normal tool permissions.
            # Never replay a previous transfer, invent a reason or resend a result.
            self._backend_started.clear()
            async with asyncio.timeout(self.reason_backend_timeout):
                await self._send({'type': 'response.create'})
                await self._backend_started.wait()
            return

    async def ask_reason(self, language):
        question, phrase = {
            'it': ('Qual è il motivo della chiamata?', 'motivo della chiamata'),
            'en': ('What is the reason for your call?', 'reason for your call'),
        }[language]
        self._reason_phrase = phrase
        self._reason_baseline = getattr(self, '_played_speech_sequence', 0)
        try:
            async with asyncio.timeout(12):
                await self._append('commentary', f'Ask only this question verbatim once, then listen: “{question}”')
                # Lookup speech queued before this cue cannot arm the reminder.
                while (not self._reason_cue
                       or (getattr(self, '_played_speech_sequence', 0) - self._reason_baseline) * FRAME_MS < 160
                       or getattr(self, '_played_quiet_bytes', 0) < 8000):
                    if self._closed or self._closed_event.is_set():
                        raise ProviderError('provider_disconnected')
                    await asyncio.sleep(.05)
        finally:
            self._reason_phrase = self._reason_prefix = ''
            self._reason_cue = False

    async def respond(self, instructions=None, *, response_id=None):
        if response_id is not None:
            return await super().respond(instructions, response_id=response_id)
        if not (self._profile or {}).get('_private_consultation'):
            return await self._wait_for_greeting()
        activation = asyncio.create_task(self._activate_private_greeting())
        try:
            await self._wait_for_greeting()
        finally:
            activation.cancel()
            await asyncio.gather(activation, return_exceptions=True)

    async def _activate_private_greeting(self):
        # A silent recipient may leave the seeded opening dormant. Prompt once
        # while there is still time to hear it before the normal watchdog.
        await asyncio.sleep(self.private_greeting_activation_delay)
        if (self._closed or self._closed_event.is_set() or self._greeting_played.is_set()
                or self._signal_observed or 'playback' in self.startup_marks
                or self._last_caller_voice is not None or 'activation' in self.startup_marks):
            return
        self.startup_marks['activation'] = time.monotonic()
        try:
            await super().respond()
        except (ProviderError, LiveAcknowledgmentTimeout):
            # Playback may still arrive from the opening supplied at startup.
            pass

    async def _wait_for_greeting(self):
        # session.start already requested the opening. The media writer confirms
        # playback even if the caller interrupted and the model answered instead.
        deadline = time.monotonic() + self.greeting_timeout
        interruption_limit = deadline + self.greeting_timeout
        while self._audio_enabled and not self._greeting_played.is_set():
            try:
                await asyncio.wait_for(self._greeting_played.wait(), max(0, deadline - time.monotonic()))
            except TimeoutError:
                if self._greeting_interruption is not None:
                    # Bound the entire wait even when line noise looks like continuous speech.
                    deadline = max(deadline, min(interruption_limit,
                                                 self._greeting_interruption + self.greeting_timeout))
                onset = self.startup_marks.get('playback')
                if onset is not None and onset <= deadline:
                    deadline = max(deadline, onset + self.greeting_confirmation)
                if time.monotonic() >= deadline and not self._greeting_played.is_set():
                    raise

    async def send_audio(self, frame):
        if self._audio_enabled:
            # Content-free input activity uses the same PCMU signal threshold
            # as media diagnostics; it is not identity/intent recognition.
            signal = bool(frame) and sum(PCMU_POWER[v] for v in frame) >= len(frame)*200**2
            if signal:
                now = time.monotonic()
                if not self._greeting_played.is_set():
                    if self._last_caller_voice is None or now - self._last_caller_voice > .1:
                        self._caller_onset = now
                    self._last_caller_voice = now
                    if now - self._caller_onset >= .2:
                        self._greeting_interruption = now
                if not getattr(self,'_consultation_input_active',False):
                    self._caller_turn += 1
                    await self._emit({'type':'input_speech'})
                self._consultation_input_active = True
                self._consultation_input_at = time.monotonic()
                # Count only voice actually played after the caller last spoke.
                # This excludes the greeting and any earlier clarification.
                self._speech_at_caller_input = getattr(self, '_played_speech_sequence', 0)
                self._hold_prefix = ''
                self._hold_cue = False
            elif time.monotonic()-getattr(self,'_consultation_input_at',0)>.5:
                self._consultation_input_active = False
            await self._send({'type': 'session.input_audio.append',
                              'audio': base64.b64encode(frame).decode()})

    async def _hold_already_spoken(self):
        baseline = self._speech_at_caller_input
        if baseline is None:
            return False
        # Live can acknowledge a lookup before the tool returns. Allow a short
        # in-flight onset, but don't treat a single noisy frame as a spoken cue.
        deadline = time.monotonic() + .4
        while not self._hold_cue or (getattr(self, '_played_speech_sequence', 0) - baseline) * FRAME_MS < 160:
            if time.monotonic() >= deadline:
                return False
            await asyncio.sleep(FRAME_SECONDS)
        return True

    def audio_played(self, frame):
        if sum(PCMU_POWER[value] for value in frame) >= len(frame) * 200 ** 2:
            self._played_speech_sequence = getattr(self, '_played_speech_sequence', 0) + 1
            if self._played_speech_sequence == 1:
                self.startup_marks['playback'] = time.monotonic()
            if self._played_speech_sequence == 1600 // FRAME_BYTES:
                self._greeting_played.set()
            self._played_quiet_bytes = 0
        else:
            self._played_quiet_bytes = min(8000, getattr(self, '_played_quiet_bytes', 0) + len(frame))
            if self._reason_phrase and not self._reason_cue and self._played_quiet_bytes == 8000:
                self._reason_baseline = getattr(self, '_played_speech_sequence', 0)

    def stop_audio(self):
        self._audio_enabled = False
        self._greeting_played.set()
        self.audio.close()
        self._signal_remainder.clear()

    async def hangup(self, provider_call_id=None):
        if self._ws is None or self._ws.closed or self._closed or self._closed_event.is_set():
            return
        if not self._close_requested:
            self._close_requested = True
            await self._send({'type': 'session.close'})
        try:
            await asyncio.wait_for(self._closed_event.wait(), self.close_timeout)
        except asyncio.TimeoutError:
            await self._usage(None)

    async def close(self):
        self.stop_audio()
        try:
            await self.hangup()
        finally:
            await super().close()
