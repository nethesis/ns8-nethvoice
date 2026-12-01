"""Overlapping synthetic calls, with the caller clock and one Activity row per phone."""
from concurrent.futures import ThreadPoolExecutor
import time

from latency import score_greeting
from scenarios import REMEMBER_PHRASE, matches, require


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
        phone.dial(routes[transports[role]])
        greeting, reply = None, None
        try:
            greeting = phone.greeting_capture()
            if phone.status()['call'] == 'CONFIRMED':
                mark = phone.mark()
                phone.play(case.clips['remember'])
                reply = phone.listen(mark, 18)
        except Exception as exc:
            row['callers'][role]['capture_error'] = str(exc)
        return greeting, reply

    case.dial_attempted = True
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
    for role, result in row['callers'].items():
        records = [r for r in runs if r['caller_number'] == case.number(role)]
        require(len(records) == 1, 'Expected one Activity record for each disposable phone')
        run = records[0]
        result.update({k: run.get(k) for k in ('run_id', 'adapter', 'outcome', 'first_output_ms', 'error_code')})
        events = case.lab.trace(run['run_id'], transports[role])['events']
        result['warnings'] = [e.get('provider_code') for e in events if e['event_type'] == 'provider_warning']
        greeting, reply = captures[role]
        if greeting:
            origin, audio = greeting
            result.update(score_greeting(case.speech.greeting_words(audio), origin))
        result['reply_audio_present'] = bool(reply)
        result['heard_reply'] = bool(reply and matches(case.speech.transcribe(reply, 'it'), REMEMBER_PHRASE))
    check_callers(row['callers'].values(), cap)
