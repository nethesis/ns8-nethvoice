"""Overlapping synthetic calls, with the caller clock and one Activity row per phone."""
from concurrent.futures import ThreadPoolExecutor
import io
import os
import time
import wave

from latency import score_greeting
from media import MediaError, speech_edges
from scenarios import REMEMBER_PHRASE, matches, require


BUSY_PROMPT = r"\b(?:circuits?\b.{0,30}\bbusy|(?:linee|circuiti)\b.{0,30}\boccupat[ei])\b"
MEDIA_PHASES = {'media_bridge', 'media_prepare', 'provider_start', 'provider_audio', 'greeting', 'pbx_audio'}


def score_received_greeting(speech, capture):
    if capture is None:
        return {'greetings': 0, 'greeting_evidence': 'capture_unavailable'}
    origin, audio = capture
    with wave.open(io.BytesIO(audio), 'rb') as wav:
        rate = wav.getframerate()
        start, _ = speech_edges(rate, wav.readframes(wav.getnframes()))
    if start is None:
        return {'greetings': 0, 'greeting_evidence': 'below_audio_threshold'}
    words = speech.greeting_words(audio)
    result = score_greeting(words, origin)
    result['first_audible_frame_ms'] = max(0, round(origin + 1000 * start / (2 * rate)))
    if result['greetings'] == 1:
        result['greeting_evidence'] = 'matched'
    elif result['greetings'] > 1:
        result['greeting_evidence'] = 'repeated'
    else:
        result['greeting_evidence'] = 'words_unmatched' if words else 'audio_unrecognized'
    return result


def heard_capacity_prompt(speech, audio):
    return bool(audio and any(matches(speech.transcribe(audio, locale), BUSY_PROMPT) for locale in ('en', 'it')))


def media_events(events):
    fields = ('event_type', 'phase', 'status', 'elapsed_ms', 'duration_ms', 'error_code', 'provider_code')
    return [{field: event[field] for field in fields if event.get(field) is not None}
            for event in events if event['event_type'] == 'provider_output' or event.get('phase') in MEDIA_PHASES
            or event.get('error_code') == 'media_backpressure' or event.get('provider_code') == 'media_output_degraded']


def check_callers(callers, cap):
    for transport in {r['transport'] for r in callers}:
        results = [r for r in callers if r['transport'] == transport]
        admitted = [r for r in results if r['outcome'] == 'completed']
        expected = min(cap, len(results)) if transport == 'live' else len(results)
        require(len(admitted) == expected, 'Unexpected number of completed calls for ' + transport)
        adapter = 'live_ws' if transport == 'live' else 'realtime'
        require(all(r['adapter'] == adapter and r['still_connected'] and
                    r.get('greetings') == 1 and r.get('heard_reply') for r in admitted),
                'An admitted caller disconnected or missed the welcome or reply')
    require(all(r['outcome'] == 'completed' or (r['outcome'], r['error_code']) == ('fallback', 'capacity_exceeded')
                for r in callers), 'Unexpected terminal outcome under load')


def measure_load(case, row):
    count = int(case.case.rsplit('-', 1)[-1])
    roles = ('caller', 'colleague', 'alternate', 'denied')[:count]
    transports = {role: ('live' if case.case.startswith('mixed-') and i % 2 == 0 else case.transport)
                  for i, role in enumerate(roles)}
    routes = {t: case.lab.configure(t, callbacks=False, hangup=False,
                                    instructions="Saluta il chiamante, poi attendi la sua richiesta.")
              for t in set(transports.values())}
    baseline = {r['run_id'] for t in routes for r in case.lab.activity(t)}
    cap = int(case.lab._ssh(['podman', 'exec', 'satellite', 'sh', '-c',
                            'printf "%s" "${VOICE_AGENT_LIVE_WS_MAX_CALLS:-2}"']))
    row.update(live_cap=cap, callers={role: {'transport': transports[role]} for role in roles})

    def capture(role):
        phone = case.phones[role]
        start = phone.mark()
        phone.dial(routes[transports[role]])
        greeting, reply, fallback_audio = None, None, None
        try:
            greeting = phone.greeting_capture()
            if phone.status()['call'] == 'CONFIRMED':
                mark = phone.mark()
                phone.play(case.clips['remember'])
                reply = phone.listen(mark, 18)
        except Exception as exc:
            row['callers'][role]['capture_error'] = str(exc)
        if greeting is None:
            # A fast capacity fallback may end before greeting_capture observes SIP answer.
            try:
                fallback_audio = phone.received(start)
            except MediaError:
                pass
        return greeting, reply, fallback_audio

    case.dial_attempted = True
    since = int(time.time()) - 2
    with ThreadPoolExecutor(max_workers=count) as pool:
        started = time.monotonic()
        try:
            captures = dict(zip(roles, pool.map(capture, roles)))
            # The reported collapse happened up to 25 seconds into a call.
            time.sleep(max(0, 35 - (time.monotonic() - started)))
            for role in roles:
                row['callers'][role]['still_connected'] = case.phones[role].status()['call'] == 'CONFIRMED'
        finally:
            list(pool.map(lambda role: case.phones[role].hangup(), roles))

    deadline = time.monotonic() + 20
    while True:
        runs = [r for t in routes for r in case.lab.activity(t) if r['run_id'] not in baseline and not r.get('parent_run_id')]
        if len(runs) == count and all(r['outcome'] != 'running' for r in runs):
            break
        require(time.monotonic() < deadline, 'Missing terminal Activity for one or more callers')
        time.sleep(.5)
    live_numbers = {case.number(role) for role in roles if transports[role] == 'live'}
    live_runs = [run['run_id'] for run in runs if run['caller_number'] in live_numbers]
    live_started = case.lab.live_audio_markers(live_runs, since) if live_runs else {}
    for role, result in row['callers'].items():
        records = [r for r in runs if r['caller_number'] == case.number(role)]
        require(len(records) == 1, 'Expected one Activity record for each disposable phone')
        run = records[0]
        result.update({k: run.get(k) for k in ('run_id', 'adapter', 'outcome', 'first_output_ms', 'error_code')})
        events = case.lab.trace(run['run_id'], transports[role])['events']
        result['warnings'] = [e.get('provider_code') for e in events if e['event_type'] == 'provider_warning']
        result['media_events'] = media_events(events)
        if transports[role] == 'live':
            result['live_startup_ms'] = live_started.get(run['run_id'])
        greeting, reply, fallback_audio = captures[role]
        if (result['outcome'], result['error_code']) == ('fallback', 'capacity_exceeded'):
            result['capacity_prompt_heard'] = heard_capacity_prompt(
                case.speech, fallback_audio or (greeting[1] if greeting else None))
        else:
            result.update(score_received_greeting(case.speech, greeting))
        result['reply_audio_present'] = bool(reply)
        result['heard_reply'] = bool(reply and matches(case.speech.transcribe(reply, 'it'), REMEMBER_PHRASE))
    check_callers(row['callers'].values(), cap)
    require(all(result.get('capacity_prompt_heard', False) for result in row['callers'].values()
                if result['error_code'] == 'capacity_exceeded'), 'An overflow caller missed the PBX busy announcement')
    if os.getenv('NVAGENT_REQUIRE_AUDIO_MARKERS') == '1':
        require(all({'ready', 'packet', 'signal', 'playback'} <= (result.get('live_startup_ms') or {}).keys()
                    for result in row['callers'].values()
                    if result['transport'] == 'live' and result['outcome'] == 'completed'),
                'An admitted caller lacks provider or Asterisk startup markers')
