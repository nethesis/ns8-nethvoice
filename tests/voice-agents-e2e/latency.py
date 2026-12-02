"""Score the Italian welcome on the silent SIP caller's clock."""
import math
import re
from statistics import median

from scenarios import require

SALUTATIONS = {"benvenuto", "benvenuta", "benvenuti", "benvenute", "buongiorno",
               "buonasera", "ciao", "salve"}
STARTUP_MARKS = {"ws_connect_begin", "ws_connected", "session_start_send_begin", "session_start_sent", "ready",
                 "db_accept_begin", "db_accepted", "bridge_started", "packet",
                 "signal", "playback"}
STARTUP_AUDIO = {"packets_to_signal", "max_packet_gap_ms", "leading_quiet_ms",
                 "queued_at_signal_ms", "leading_quiet_queued_ms"}
STARTUP_INTERVALS = {
    "websocket_connect": ("ws_connect_begin", "ws_connected"),
    "websocket_to_session_send": ("ws_connected", "session_start_send_begin"),
    "session_send": ("session_start_send_begin", "session_start_sent"),
    "session_send_to_ready": ("session_start_send_begin", "ready"),
    "database_accept": ("db_accept_begin", "db_accepted"),
    "first_packet_to_signal": ("packet", "signal"),
    "signal_to_playback": ("signal", "playback"),
    "db_accepted_relative_to_signal": ("signal", "db_accepted"),
    "bridge_started_relative_to_signal": ("signal", "bridge_started"),
}


def score_greeting(words, origin_ms):
    tokens = [word.casefold() for word, _ in words]
    openings = []
    for marker, word in enumerate(tokens):
        if word not in ("corallo", "corello") or marker == 0 or tokens[marker - 1] != "laboratorio":
            continue
        # Allow a direct address or one linking preposition. Unrelated speech
        # before the actual welcome must not bring its onset forward.
        first = marker - 2
        if first >= 0 and tokens[first] in ("al", "dal", "del", "nel", "il"):
            first -= 1
        if first < 0 or tokens[first] not in SALUTATIONS:
            first = None
        if first is None and marker + 1 < len(tokens) and tokens[marker + 1] in SALUTATIONS:
            first = marker - 1
            end = marker + 1
        else:
            end = marker
        if first is not None and any(words[i+1][1] - words[i][1] > 1.2 for i in range(first, end)):
            first = None
        if first is not None:
            openings.append(first)
    result = {"greetings": len(openings)}
    if len(openings) == 1:
        result["onset_ms"] = max(0, round(origin_ms + 1000 * words[openings[0]][1]))
    return result


def score_default_greeting(words):
    """Recognize common Italian greetings without requiring fixture branding."""
    openings = []
    tokens = [word.casefold() for word, _ in words]
    for pos, token in enumerate(tokens):
        lookahead = " ".join(tokens[pos:pos + 5])
        thanks = lookahead.startswith(("grazie per aver chiamato", "grazie della chiamata"))
        salutation = (token in SALUTATIONS or token == "pronto" and pos == 0
                      or lookahead.startswith(("buon giorno", "buona sera")))
        if not (salutation or thanks):
            continue
        if openings:
            previous = openings[-1]
            close = words[pos][1] - words[previous][1] <= 1
            joined = tokens[previous + 1:pos] in (["e"], ["ed"])
            # "Salve e benvenuti" and "Buongiorno, grazie per aver chiamato" are single openings.
            if close and (joined or (thanks and pos == previous + 1)):
                continue
        openings.append(pos)
    if not openings:
        # A default opening can introduce the assistant and offer help without a salutation.
        text = " ".join(tokens)
        return len(re.findall(
            r"\b(?:sono|mi chiamo) (?:[\w’']+ ){1,6}?come (?:posso|possiamo) "
            r"(?:aiutar\w+|essere (?:d['’]aiuto|utile))\b", text))
    return len(openings)


def comparison_rows(cases, count):
    for pair in range(1, count + 1):
        variants = ("configured", "default") if pair % 2 else ("default", "configured")
        for transport, mode in cases:
            for variant in variants:
                yield dict(transport=transport, case=mode, pair=pair, greeting_variant=variant, status="not_run")


def comparison_summary(rows):
    pairs = {}
    for row in rows:
        pairs.setdefault((row["case"], row["pair"]), {})[row["greeting_variant"]] = row
    details = []
    for (mode, number), variants in pairs.items():
        configured, default = (variants[variant] for variant in ("configured", "default"))
        complete = (configured.get("model") == default.get("model")
                    and all(row["status"] == "passed" and row.get("startup_diagnostics_complete")
                            for row in (configured, default)))
        result = dict(mode=mode, pair=number, complete=complete)
        if complete:
            result.update(configured_first_word_ms=configured["first_word_ms"],
                          default_first_word_ms=default["first_word_ms"],
                          configured_minus_default_ms=configured["first_word_ms"] - default["first_word_ms"],
                          configured_minus_default_startup_ms={
                              name: value - default["live_startup_intervals_ms"][name]
                              for name, value in configured["live_startup_intervals_ms"].items()})
        details.append(result)
    modes = {}
    for mode in ("vad", "continuous"):
        samples = [pair for pair in details if pair["mode"] == mode]
        deltas = [pair["configured_minus_default_ms"] for pair in samples if pair["complete"]]
        modes[mode] = dict(pairs=len(samples), complete_pairs=len(deltas),
                           median_configured_minus_default_ms=median(deltas) if deltas else None)
    return dict(passed=bool(details) and all(pair["complete"] for pair in details), modes=modes, pairs=details)


def add_startup_diagnostics(lab, rows, since):
    calls = [row for row in rows if row["transport"] == "live" and row.get("run_id")]
    if not calls:
        return
    records = lab.live_startup_diagnostics([row["run_id"] for row in calls], since)
    for row in calls:
        record = records.get(row["run_id"], {})
        marks = record.get("startup", {})
        row["live_startup_ms"] = marks
        row["live_startup_audio"] = record.get("startup_audio", {})
        row["startup_diagnostics_complete"] = (
            STARTUP_MARKS <= marks.keys() and STARTUP_AUDIO <= row["live_startup_audio"].keys())
        row["live_startup_intervals_ms"] = {
            name: marks[end] - marks[start] for name, (start, end) in STARTUP_INTERVALS.items()
            if start in marks and end in marks}


def measure_greeting(case, row):
    variant = row.get("greeting_variant")
    options = dict(callbacks=False)
    if variant == "default":
        options["greeting"] = ""
    route = case.configure(**options)
    phone = case.history.latency_phone(case.case)
    case.baseline = {r["run_id"] for r in case.lab.activity(case.transport)}
    case.dial_attempted = True
    phone.dial(route)
    try:
        origin, wav = phone.greeting_capture()
    finally:
        phone.hangup()
        activity = case.terminal_activity()
        row.update(run_id=activity["run_id"], outcome=activity["outcome"], adapter=activity["adapter"],
                   error_code=activity.get("error_code"), first_output_ms=activity.get("first_output_ms"))
        if variant:
            row.update(workflow_version=activity.get("workflow_version"), model=activity.get("model"),
                       expected_workflow_version=case.lab.versions[case.transport])
    events = case.lab.trace(row["run_id"], case.transport)["events"]
    row["phases"] = [{k: event[k] for k in ("event_type", "phase", "elapsed_ms", "duration_ms") if k in event}
                     for event in events if event.get("event_type") in ("provider_output", "response_started")
                     or event.get("phase") in
                     ("origination", "webhook_wait", "provider_accept", "provider_sideband", "provider_answer",
                      "media_prepare", "provider_start", "provider_output", "provider_audio", "greeting", "pbx_audio")]
    words = case.speech.greeting_words(wav)
    if variant == "default":
        row["greetings"] = score_default_greeting(words)
    else:
        row.update(score_greeting(words, origin))
    if variant and words:
        row["first_word_ms"] = max(0, round(origin + 1000 * words[0][1]))
    if not variant and row["greetings"] != 1:
        row["heard"] = " ".join(word for word, _ in words)[:160]
    expected = "live_ws" if case.transport == "live" else "realtime"
    require(activity["adapter"] == expected, f"Expected {expected} adapter, observed {activity['adapter']}")
    require(activity["outcome"] == "completed", f"Expected completed call, observed {activity['outcome']}")
    if variant:
        require(row["workflow_version"] == row["expected_workflow_version"],
                "Activity did not use the test publication for this greeting variant")
        require(bool(row["model"]), "Expected a model in the paired call Activity")
    require(row["greetings"] == 1, f"Expected one {variant or 'configured'} greeting, observed {row['greetings']}")


def latency_summary(rows, transport="live"):
    onsets = sorted(row["onset_ms"] for row in rows if row.get("greetings") == 1 and "onset_ms" in row)
    within = sum(ms <= 3000 for ms in onsets)
    fallback = sum(row.get("outcome") == "fallback" or any(run.get("outcome") == "fallback" for run in row.get("observed", {}).get("runs", []))
                   for row in rows)
    # An unobserved welcome has infinite latency in the percentile denominator.
    rank = math.ceil(.95 * len(rows))
    return {"transport": transport, "required_p95_ms": 3000 if transport == "live" else None,
            "attempts": len(rows), "heard_once": len(onsets), "within_3000_ms": within,
            "missing_or_unverified": sum(row.get("greetings", 0) == 0 for row in rows),
            "duplicated": sum(row.get("greetings", 0) > 1 for row in rows), "known_fallbacks": fallback,
            "median_heard_ms": median(onsets) if onsets else None,
            "p95_ms": onsets[rank-1] if 0 < rank <= len(onsets) else None,
            "worst_ms": max(onsets) if onsets and len(onsets) == len(rows) else None,
            "passed": bool(rows) and all(row["status"] == "passed" for row in rows)
                      and len(onsets) == len(rows) and (transport == "realtime" or within >= rank)}
