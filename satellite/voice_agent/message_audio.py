"""Synthesized audio delivered through native voicemail or a PIN-verified callback."""
import asyncio
import base64
import io
import os
import wave
from dataclasses import dataclass, field
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

import aiohttp

from .ari import CALLBACK_RING_SECONDS, new_channel_id
from .consultation_transport import ConsultationNotSent, bounded_json, private_url
from .drain import admit_work

MODELS = {'en': 'aura-2-thalia-en', 'it': 'aura-2-cinzia-it'}
MAX_WAV = 800044
CALLBACK_PIN_SECONDS = 38


def next_work_time(utc, zone, start, end):
    local = utc.replace(tzinfo=timezone.utc).astimezone(zone)
    if local.weekday() < 5 and start <= local.time() < end:
        return utc
    day = local.date()
    if local.time() >= start or local.weekday() >= 5:
        day += timedelta(days=1)
    while day.weekday() >= 5:
        day += timedelta(days=1)
    return datetime.combine(day, start, zone).astimezone(timezone.utc).replace(tzinfo=None)


class AudioService:
    def __init__(self, messaging):
        self.messaging = messaging

    async def tts(self, message, text):
        key = os.getenv('DEEPGRAM_API_KEY')
        snapshot = await self.messaging.db_snapshot(self.messaging.destination(message)[0])
        language = snapshot['conversation']['language'].split('-')[0] if snapshot else ''
        model = MODELS.get(language, MODELS['en'] if language == 'auto' else None)
        if not key or not model:
            raise ConsultationNotSent('tts_unconfigured')
        try:
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=12)) as session:
                async with session.post('https://api.deepgram.com/v1/speak', json={'text': text},
                        headers={'Authorization': 'Token ' + key}, params={
                            'encoding': 'linear16', 'sample_rate': 8000, 'container': 'wav', 'model': model,
                        }) as response:
                    if response.status != 200:
                        transient = response.status in (408, 429) or response.status >= 500
                        raise ConsultationNotSent('tts_unavailable' if transient else 'tts_rejected')
                    try:
                        await response.content.readexactly(MAX_WAV+1)
                    except asyncio.IncompleteReadError as error:
                        audio = error.partial
                    else:
                        raise ConsultationNotSent('tts_audio_too_long')
            with wave.open(io.BytesIO(audio), 'rb') as wav:
                if wav.getparams()[:3] != (1, 2, 8000):
                    raise ConsultationNotSent('tts_invalid_audio')
                pcm = wav.readframes(wav.getnframes())
                if not pcm or len(pcm) % 2:
                    raise ConsultationNotSent('tts_invalid_audio')
            # Normalize streaming RIFF sizes and retain short utterances when
            # the native mailbox's minimum recording duration is one second.
            pcm = pcm.ljust(17600, b'\0')
            duration = len(pcm) / 16000
            if duration > 49:
                raise ConsultationNotSent('tts_audio_too_long')
            encoded = io.BytesIO()
            with wave.open(encoded, 'wb') as wav:
                wav.setparams((1, 2, 8000, 0, 'NONE', 'not compressed'))
                wav.writeframes(pcm)
            return encoded.getvalue(), duration
        except (aiohttp.ClientError, TimeoutError, EOFError, wave.Error) as error:
            raise ConsultationNotSent('tts_unavailable') from error

    async def request(self, method, identifier, payload=None):
        token = os.environ['VOICE_AGENT_RUNTIME_TOKEN']
        url = private_url(os.getenv('VOICE_AGENT_RECIPIENT_URL', ''))
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=8)) as session:
            async with session.request(method, f'{url}/v1/agent-audio/{identifier}', json=payload,
                    allow_redirects=False, headers={'Authorization': 'Bearer ' + token}) as response:
                if response.status in (400, 403, 404, 412):
                    raise ConsultationNotSent('mailbox_unavailable')
                if response.status != 200:
                    raise ValueError('audio_delivery_unverified')
                return await bounded_json(response)

    async def stage(self, message, recipient, text, channel):
        audio, duration = await self.tts(message, text)
        # Synthesis can take seconds. Refresh both participants before any
        # channel receives an artifact or initiates a delivery.
        current = await self.messaging.authorized(message)
        if not current or current['account_id'] != recipient['account_id']:
            raise ConsultationNotSent('recipient_unauthorized')
        settings = await self.messaging.db('settings', message['conversation']['agent_id'])
        if channel == 'voicemail' and (not current.get('deposit_allowed') or not settings.get('voicemail_enabled')):
            raise ConsultationNotSent('mailbox_unavailable')
        if channel == 'phone' and not settings.get('callback_enabled'):
            raise ConsultationNotSent('callback_disabled')
        if channel == 'phone' and (not current.get('callback_allowed')
                                   or current['effective_presence'] != 'online' or current['device_state'] != '0'):
            raise ConsultationNotSent('recipient_unavailable')
        payload = {'extension': current['mainextension'], 'account': current['account_id'],
                   'username': current['recipient_id'], 'channel': channel,
                   'audio': base64.b64encode(audio).decode('ascii')}
        try:
            return await self.request('POST', message['id'], payload), duration
        except aiohttp.ClientConnectorError as error:
            raise ConsultationNotSent('audio_delivery_unavailable') from error


class VoicemailDelivery:
    def __init__(self, audio):
        self.audio = audio

    async def send(self, message, recipient, text):
        value, _ = await self.audio.stage(message, recipient, text, 'voicemail')
        return value.get('delivered') is True

    async def reconcile(self, message):
        _, _, extension, _ = self.audio.messaging.destination(message)
        value = await self.audio.request('PUT', message.get('receipt_id') or message['id'], {'extension': extension})
        return value.get('delivered') is True


@dataclass
class Callback:
    message_id: str
    ready: asyncio.Event = field(default_factory=asyncio.Event)
    gone: asyncio.Event = field(default_factory=asyncio.Event)
    played: asyncio.Event = field(default_factory=asyncio.Event)
    playback_id: str | None = None


class PhoneDelivery:
    def __init__(self, audio, controller):
        self.audio, self.controller = audio, controller
        self.channels = {}
        self.playbacks = {}

    async def next_attempt(self, message, recipient, now):
        settings = await self.audio.messaging.db('settings', message['conversation']['agent_id'])
        start = time.fromisoformat(settings['callback_start'])
        end = time.fromisoformat(settings['callback_end'])
        zone = ZoneInfo(os.getenv('VOICE_AGENT_CDR_TIMEZONE', 'UTC'))
        initial = message['created_at'] + timedelta(minutes=15)
        checked = max(now, initial)
        if recipient['effective_presence'] != 'online' or recipient['device_state'] != '0':
            checked = max(checked, now + timedelta(minutes=15))
        return next_work_time(checked, zone, start, end)

    def event(self, event):
        kind = event.get('type')
        playback = event.get('playback') or {}
        if kind == 'PlaybackFinished':
            callback = self.playbacks.get(playback.get('id'))
            if not callback:
                return False
            if playback.get('state') == 'done':
                callback.played.set()
            return True
        channel = event.get('channel') or {}
        callback = self.channels.get(channel.get('id'))
        if not callback:
            return False
        if kind in ('ChannelDestroyed', 'StasisEnd', 'ChannelHangupRequest'):
            callback.gone.set()
        if (kind == 'StasisStart' and channel.get('state') == 'Up'
                and (channel.get('dialplan') or {}).get('context') == 'voice-agent-message-callback'
                and event.get('args') == ['message_callback', callback.message_id]):
            callback.ready.set()
        return True

    async def send(self, message, recipient, text):
        work = admit_work()
        if work is None:
            raise ConsultationNotSent('runtime_draining')
        channel = new_channel_id()
        callback = Callback(message['id'])
        started = False
        self.channels[channel] = callback
        try:
            staged, duration = await self.audio.stage(message, recipient, text, 'phone')
            extension = recipient['mainextension']
            mailbox = extension+'@'+staged['context']
            current = await self.audio.messaging.authorized(message)
            if (not current.get('callback_allowed') or current['effective_presence'] != 'online'
                    or current['device_state'] != '0'):
                raise ConsultationNotSent('recipient_unavailable')
            await self.controller.originate_message_callback(channel, message['id'], extension, mailbox)
            # ARI returns at originate. Allow a full authentication window
            # even if the device answers at the end of the ringing interval.
            async with asyncio.timeout(CALLBACK_RING_SECONDS + CALLBACK_PIN_SECONDS):
                while not callback.ready.is_set():
                    try:
                        await race(callback.ready, callback.gone, 2)
                    except TimeoutError:
                        owner = await self.audio.messaging.authorized(message)
                        if (callback.gone.is_set() or not owner.get('callback_allowed')
                                or owner['effective_presence'] not in ('online', 'ringing', 'busy')):
                            raise ConsultationNotSent('recipient_unavailable')
            owner = await self.audio.messaging.authorized(message)
            if not owner.get('callback_allowed') or owner['effective_presence'] not in ('online', 'busy'):
                raise ConsultationNotSent('recipient_unauthorized')
            if await self.controller.get_variable(channel, 'AUTH_MAILBOX') != extension:
                raise ConsultationNotSent('callback_unauthenticated')
            callback.playback_id = new_channel_id()
            self.playbacks[callback.playback_id] = callback
            start = asyncio.get_running_loop().time()
            started = True
            await self.controller.play_message(channel, callback.playback_id, message['id'])
            await race(callback.played, callback.gone, duration + 5)
            return asyncio.get_running_loop().time() - start >= duration - 0.3
        except Exception as error:
            if not started:
                raise ConsultationNotSent('callback_not_played') from error
            return False
        finally:
            self.channels.pop(channel, None)
            self.playbacks.pop(callback.playback_id, None)
            try:
                await self.controller.hangup(channel)
            except Exception:
                pass
            finally:
                work.close()
            try:
                await self.audio.request('DELETE', message['id'])
            except Exception:
                pass


async def race(success, gone, timeout):
    tasks = [asyncio.create_task(event.wait()) for event in (success, gone)]
    try:
        done, _ = await asyncio.wait(tasks, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
        if tasks[0] not in done or gone.is_set():
            raise TimeoutError('channel_playback_incomplete')
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
