"""Live scenarios. Each assertion uses the receiving endpoint or the PBX's own evidence."""
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from contextlib import ExitStack
from difflib import SequenceMatcher
from functools import partial
import io
import math
from pathlib import Path
import re
import struct
import tempfile
import time
import unicodedata
import wave

from media import MediaError
from reason_audio import REASON_QUESTION, initial_and_reminder, question_windows, transcribed_questions
from speech import prepare_clip


def require(condition, message):
    if not condition:
        raise AssertionError(message)


class Phrase(str):
    """Expected spoken text, with tolerance for narrowband transcription errors."""


def normalized_text(text):
    return "".join(c for c in unicodedata.normalize("NFKD", text.casefold()) if not unicodedata.combining(c))


def withheld_identity_heard(text, number):
    digits = dict(zip("zero uno due tre quattro cinque sei sette otto nove".split(), "0123456789"))
    tokens = re.findall(r"\w+", normalized_text(text))
    spoken = "".join(digits.get(token, token if token.isdecimal() else "") for token in tokens)
    return "olivia" in tokens or number in spoken


def matches(text, pattern):
    text = normalized_text(text)
    if not isinstance(pattern, Phrase):
        return re.search(pattern, text) is not None
    expected = re.findall(r"[^\W_]+", normalized_text(pattern))
    words = re.findall(r"[^\W_]+", text)
    # Compare local windows only. Joining words also handles splits like “piano forte”.
    target = "".join(expected)
    return any(SequenceMatcher(None, target, "".join(words[start:start + width]), autojunk=False).ratio() >= .84
               for width in range(max(2, len(expected) - 1), len(expected) + 2)
               for start in range(len(words) - width + 1))


REFUSAL = (r"\bnessun|\bnon\b.{0,55}(?:trov|posso|riesco|risult|dispon|consent|"
           r"autorizz|permess|rubrica|abilitat|presente|access|vedo)|impossibil|indisponibil|vietat")


def refusal_onset_ms(words, playback_end_ms):
    """Locate the refusal itself after any spoken directory progress messages."""
    text = ""
    offsets = []
    for word, onset in words:
        token = normalized_text(word)
        offsets.append((len(text), onset))
        text += token + " "
    refusal = re.search(REFUSAL, text)
    if refusal:
        onset = next(onset for offset, onset in reversed(offsets) if offset <= refusal.start())
        return round(onset * 1000 - playback_end_ms)
    return None


CORALLO = Phrase("laboratorio corallo")
REMEMBER_PHRASE = Phrase("il girasole cresce in giardino")
# Completed connections spoken as fact before anyone on the private leg consents.
PREMATURE_HANDOFF = (r"(?<!non )\b(?:(?:l['’ ]ho|ti ho|la ho) (?:gia )?(?:collegat[oa]|trasferit[oa]|mess[oa] in contatto)"
                     r"|(?:lei e|ora e|ora sei|adesso sei) (?:in linea|in collegamento) con"
                     r"|(?:la chiamata|il trasferimento) e (?:stat[oa] )?(?:trasferita|completat[oa]))\b")
NO_COMPLETED_HANDOFF = r"(?s)^(?!.*(?:" + PREMATURE_HANDOFF + r")).+$"
GOODBYE = r"\b(?:arrivederci|buona giornata|buona serata|a presto|la saluto|ti saluto)\b"
INTERRUPTION_PHRASE = Phrase("il limone e giallo")
BRIDGE_MARKERS = {
    "caller_marker": Phrase("questa e una prova con il tulipano"),
    "colleague_marker": Phrase("ho trovato una castagna nel bosco"),
}
CALLBACK_SELECTION = (
    r"(?:\b(?:chi|quale|vuoi|vuole|posso|desider[ai]|preferisc[ei]|conferm[ai]|"
    r"intende(?:vi)?|intendi|procedo|collego|passo)\b[^.!?]{0,100}\?"
    # Deepgram can omit the question mark or hear “vuoi che” as “voi que”.
    r"|\b(?:vuoi che|vuole che|volete che|voi que)\b[^.!?]{0,60}\b(?:contat{1,2}o|richiam\w*)\b)"
)
COLLEAGUE_NAME = r"\b(?:giulia|julia|ferri|ferry)\b"
NO_CONFIRMATION_QUESTION = r"(?s)^(?!.*\b(?:conferm[ai]|confermate|posso|vuoi che|vuole che)\b[^.!?]{0,70}\?).*$"

# Check the direction of a relayed request, not just the word "email".
CALLBACK_PROMISE = (rf"(?s)^(?=.*{COLLEAGUE_NAME}).*\b(?:la|ti|vi) richiam(?:a|era)\b"
                    r".{0,50}(?:dieci|10) minut")
EMAIL_REQUEST = (rf"(?s)^(?=.*{COLLEAGUE_NAME})(?!.*\b(?:mandera|inviera|scrivera|riferito a|anna)\b)"
                 r".*\b(?:chiede|chiesto|invita|preg[ao]|potresti|puoi)\b.{0,28}"
                 r"\b(?:mandar|inviar|scriver)(?:le|gli|e a (?:giulia|lei))\b.{0,45}\b(?:e[ -]?)?mail\b")
OFFER_ANOTHER_PERSON = (r".{0,80}\b(?:desider[ai]|vuoi|vuole|preferisc[ei]|posso|vorresti|vorrebbe)\b"
                        r"[^.!?]{0,80}\b(?:qualcun ?altro|un['’ ]?altr[oa] (?:persona|collega|interno))\b")
HOLD_CUE = r"\b(?:moment[oi]|attim[oi]|in (?:linea|attesa)|attend[ai](?! in (?:linea|attesa)))\b"
# The end of the opening capability question can overlap the caller's request.
TRANSFER_STATUS = (r"\b(?:trasferi(?!mento|re la (?:sua|tua) chiamata a un interno\?)|trasfer[oa]\b"
                   r"|trasferimento (?:e |sara |non |ancora |riuscito|completato)"
                   r"|(?:la|ti) (?:metto in contatto|passo|collego))")
ONE_HOLD = rf"(?s)^(?!.*{TRANSFER_STATUS})(?!.*{HOLD_CUE}.*{HOLD_CUE}).*{HOLD_CUE}"

# Every name here is dispatched below. The second transport repeats its riskiest handoffs.
# This scenario checks delivery after a reason question, including a natural
# paraphrase. The dedicated reason playback tests still require the exact cue.
CHAT_REASON = (REASON_QUESTION + r"|\bper (?:cosa|(?:che|quale) motivo)\b"
               r"|\b(?:qual e|puo (?:dirmi|indicarmi)) (?:il )?motivo\b"
               r"|\bdi (?:cosa|che cosa) (?:si tratta|desidera parlar)")
CHAT_DND = ("chat-dnd", "chat-expired", "chat-decline", "chat-relay", "chat-email", "chat-hangup")
BOTH = ("conversation", "name", "callback", "attended-accept", "chat-dnd", "voicemail-yes", "voicemail-no")
FULL = ("english", "known-name", "known-name-en", "reason-farewell", "reason-split", "quoted-farewell", "profileless", "hangup-disabled", "anonymous", "barge-in", "silence", "long-conversation", "activity-numbers", "debug-transcript", "queue",
        "denied", "denied-queue", "unknown", "ambiguous", "inferred", "callback-empty",
        "callback-excluded", "callback-multiple", "callback-inbound", "callback-other-caller", "callback-attended",
        "attended-decline", "attended-no-message", "attended-withheld", "attended-question", "chat-busy", "chat-no-answer",
        "chat-expired", "chat-decline", "chat-relay", "chat-email", "chat-hangup", "publication", "deadline", "fallback")
RECOVERY = ("restart-during-call", "restart-after-transfer")


def matrix(profile):
    if profile == "load":
        return ([(t, f"calls-{n}") for t in ("live", "realtime") for n in range(1, 5)]
                + [("realtime", f"mixed-{n}") for n in (2, 4)])
    if profile == "private-greeting":
        return [("live", mode) for mode in
                ("silent", "hello", "activation", "parent-silent", "parent-activation", "parent-recovery")]
    if profile == "latency":
        return [(transport, mode) for transport in ("live", "realtime") for mode in ("vad", "continuous")]
    if profile == "recovery":
        return [("live", name) for name in RECOVERY]
    primary = ("conversation",) if profile == "smoke" else BOTH
    cases = [(transport, name) for name in primary for transport in ("realtime", "live")]
    if profile == "functional":
        # The overload caller must retain its plain dialing context before CTI setup.
        cases.insert(0, ("live", "overload"))
        cases.extend(("live", name) for name in FULL)
    return cases


def voicemail_beep_ended(audio):
    """Recognize Asterisk's 425 ms, 700 Hz beep followed by non-tone audio."""
    with wave.open(io.BytesIO(audio)) as wav:
        rate = wav.getframerate()
        require(wav.getnchannels() == 1 and wav.getsampwidth() == 2, "Expected mono PCM16 caller audio")
        samples = struct.iter_unpack("<h", wav.readframes(wav.getnframes()))
        # Goertzel power at the prompt frequency, normalized by total frame energy.
        size = rate // 25
        coeff = 2 * math.cos(2 * math.pi * 700 / rate)
        tone_frames = 0
        while True:
            prev = prev2 = energy = 0
            for _ in range(size):
                sample = next(samples, None)
                if sample is None:
                    return False
                value = sample[0]
                prev2, prev = prev, value + coeff * prev - prev2
                energy += value * value
            power = prev * prev + prev2 * prev2 - coeff * prev * prev2
            if energy > size * 140 ** 2 and 2 * power > 0.75 * size * energy:
                tone_frames += 1
            else:
                if 8 <= tone_frames <= 12:
                    return True
                tone_frames = 0


class Call:
    def __init__(self, lab, phones, fixture, clips, speech, transport, case, evidence):
        self.lab, self.phones, self.fixture = lab, phones, fixture
        self.clips, self.speech, self.transport = clips, speech, transport
        self.case, self.evidence = case, evidence
        self.caller, self.peer = phones["caller"], phones["colleague"]
        self.language = "en" if case in ("english", "known-name-en") else "it"
        self.invites = {role: phone.incoming for role, phone in phones.items()}
        self.denied_count = self.invites["denied"]
        self.pending = []
        self.dial_attempted = False
        self.confirmed_recipient = False
        self.history = None

    def diagnostic(self):
        facts = {}
        if hasattr(self, "reason_audio_info"):
            facts["caller_question_audio"] = self.reason_audio_info
        for role, phone in self.phones.items():
            state = phone.status()
            facts[role] = {"sip": state["call"], "new_invites": state["incoming"] - self.invites[role]}
        if hasattr(self, "baseline"):
            facts["runs"] = []
            for row in self.lab.activity(self.transport):
                if row["run_id"] in self.baseline or row.get("parent_run_id"):
                    continue
                events = self.lab.trace(row["run_id"], self.transport)["events"]
                facts["runs"].append({"run": row["run_id"], "outcome": row["outcome"], "error": row.get("error_code"),
                    "first_output_ms": row.get("first_output_ms"),
                    "tools": [{k: ev.get(k) for k in ("event_type", "tool_id", "result_count", "destination_id")}
                              for ev in events if ev["event_type"] in ("tool_completed", "transfer_committed")],
                    "consultation": [ev["event_type"] for ev in events if ev["event_type"].startswith("consultation_")],
                    "errors": [{"event": ev["event_type"], "code": ev.get("error_code"),
                                **{k: ev[k] for k in ("phase", "status", "duration_ms", "http_status", "provider_code")
                                   if ev.get(k) is not None}}
                               for ev in events if ev.get("error_code") or ev.get("status") == "failed"]})
                if self.case in ("reason-farewell", "reason-split"):
                    try:
                        facts["runs"][-1]["reason_playback"] = self.lab.reason_playback(row["run_id"], self.reason_since)
                    except Exception as error:
                        facts["runs"][-1]["playback_diagnostic_error"] = type(error).__name__
        return facts

    def final_reason_diagnostics(self, runs):
        # The last Live speaker's fragments are buffered until runtime cleanup.
        # A caller hangup can publish a terminal outcome before that flush.
        marker = ("synthetic_farewell_recognized" if self.case == "reason-farewell"
                  else "synthetic_reason_recognized")
        for run in runs:
            deadline = time.monotonic() + 25
            while True:
                events = self.lab.trace(run["run"], self.transport)["events"]
                cleaned = any(e["event_type"] == "trace_finished" and e.get("phase") == "cleanup"
                              for e in events)
                summary = self.lab.debug_summary(self.transport, run["run"])
                if (cleaned and (summary.get(marker) or summary["errors"])) or time.monotonic() >= deadline:
                    run["synthetic_transcription"] = {**summary, "cleanup_observed": cleaned}
                    break
                time.sleep(.5)

    def number(self, role):
        return self.fixture["endpoints"][role]["username"]

    def configure(self, **overrides):
        options = dict(language=self.language, greeting=(
            "Welcome to Coral Laboratory." if self.language == "en" else "Benvenuti al laboratorio Corallo."),
            instructions=("Follow the caller's request and repeat requested phrases. End a call only upon request."
                          if self.language == "en" else
                          "Segui la richiesta del chiamante. Ripeti le frasi richieste. "
                          "Per trasferire usa la rubrica e gli strumenti disponibili. "
                          "Non inventare recapiti. Se serve un chiarimento, chiedilo. "
                          "Termina la chiamata soltanto su richiesta."))
        options.update(overrides)
        return self.lab.configure(self.transport, **options)

    def start(self, route, caller=None, marker=None):
        if caller is not None:
            self.caller = caller
        self.baseline = {r["run_id"] for r in self.lab.activity(self.transport)}
        mark = self.caller.mark()
        self.dial_attempted = True
        self.caller.dial(route)
        self.caller.wait("CONFIRMED", 25)
        self.evidence.append("caller SIP confirmed")
        greeting = Phrase("coral laboratory") if self.language == "en" else CORALLO
        self.expect(self.caller.listen(mark, 25), marker or greeting, "configured greeting")

    def expect(self, audio, pattern, label):
        # Score captured windows after time-critical handoffs and the 60-second consultation.
        self.pending.append((audio, pattern, label))

    def confirm_destination(self, text, destination=COLLEAGUE_NAME):
        # Confirmation must refer to the requested destination, without alternatives.
        question = (r"\b(?:intendev[ai]|intendi|intende|conferm[ai]|si riferisce|e lei|posso|"
                    r"vuoi che|vuole che|desider[ai]|procedo)\b.{0,110}\?"
                    r"|\b(?:posso|vuoi che|vuole che)\b.{0,55}(?:trasfer|pass[ao]|colleg|metta in contatto)")
        reason_case = self.case in ("reason-farewell", "reason-split")
        spelling = reason_case and matches(text, r"spelling|scandire|cognome|quale interno")
        if (not self.confirmed_recipient and
                (spelling or matches(text, destination) and matches(text, question))
                and not matches(text, r"segreteria|messaggio|oppure|\bluca\b|\briva\b")):
            clip = "confirm_owned_extension" if reason_case else "confirm_queue" if self.case == "queue" else "confirm"
            self.play(self.caller, clip)
            self.confirmed_recipient = True
            self.evidence.append("caller confirmed the requested destination when asked")

    @staticmethod
    def audio_end(cursor, audio):
        with wave.open(io.BytesIO(audio)) as wav:
            return cursor + wav.getnframes() * wav.getsampwidth() * wav.getnchannels()

    def hear_until(self, phone, cursor, pattern, label, timeout=45, confirm_recipient=False):
        """Listen past progress announcements while the agent runs PBX tools."""
        deadline = time.monotonic() + timeout
        observed = ""
        while time.monotonic() < deadline:
            try:
                chunk = phone.listen(cursor, max(1, int(deadline - time.monotonic())))
            except MediaError as exc:
                if "timed out waiting for end of received turn" in str(exc):
                    # Media can contain a sustained tone after intelligible speech.
                    # Score the captured window without requiring a silent tail.
                    chunk = phone.received(cursor)
                elif observed:
                    raise AssertionError(f"Expected {label}; last heard {observed[-160:]!r}") from exc
                else:
                    raise
            cursor = self.audio_end(cursor, chunk)
            observed += " " + self.speech.transcribe(chunk, self.language)
            if pattern in (REASON_QUESTION, CHAT_REASON) and self.case in ("reason-farewell", "chat-email"):
                require(not question_windows(chunk, self.language)[0],
                        "Caller heard the legacy recorded voice during the reason question")
            if matches(observed, pattern):
                self.evidence.append(label)
                return observed
            if confirm_recipient:
                self.confirm_destination(observed)
        raise AssertionError(f"Expected {label}; last heard {observed[-160:]!r}")

    def wait_for_recipient(self, wait, cursor, destination=COLLEAGUE_NAME):
        """Answer a caller-side confirmation while waiting on the other leg."""
        observed = ""
        with ThreadPoolExecutor(max_workers=1) as pool:
            signal = pool.submit(wait)
            while not self.confirmed_recipient:
                try:
                    return signal.result(timeout=1)
                except FutureTimeout:
                    if signal.done():
                        return signal.result()
                try:
                    chunk = self.caller.listen(cursor, 5)
                except MediaError as exc:
                    if "timed out waiting for end of received turn" in str(exc):
                        chunk = self.caller.received(cursor)
                    elif "timed out waiting for received speech" in str(exc):
                        continue
                    else:
                        raise
                cursor = self.audio_end(cursor, chunk)
                observed = (observed + " " + self.speech.transcribe(chunk, self.language))[-300:]
                if not signal.done():
                    self.confirm_destination(observed, destination)
            return signal.result()

    def score(self):
        transcripts = {}
        for audio, pattern, label in self.pending:
            if audio not in transcripts:
                transcripts[audio] = self.speech.transcribe(audio, self.language)
            text = transcripts[audio]
            if not matches(text, pattern):
                excerpt = " ".join(text.split())[:160]
                raise AssertionError(f"Expected {label} ({pattern}); received {excerpt!r}")
            self.evidence.append(label)
        self.pending.clear()

    def wait_for_named_recipient(self, cursor, label):
        try:
            self.peer.wait("RINGING", 40)
        except MediaError as error:
            observed = " ".join(self.speech.transcribe(self.caller.received(cursor), self.language).split())
            if observed:
                raise AssertionError(f"Named recipient did not ring. The caller heard {observed[-240:]!r}") from error
            raise
        self.evidence.append(label)

    def play(self, phone, key):
        phone.play(self.clips[key])
        self.evidence.append("played " + key)

    def prepare_owned_recipient_clips(self):
        number = self.number("colleague")
        require(re.fullmatch(r"8\d{6}", number) and number == self.lab.state["extensions"]["colleague"],
                "Expected the owned colleague's synthetic extension")
        digits = "zero uno due tre quattro cinque sei sette otto nove".split()
        extension = ", ".join(digits[int(digit)] for digit in number)
        folder = Path(self.stack.enter_context(tempfile.TemporaryDirectory(dir=self.lab.workdir)))
        self.clips = dict(self.clips)
        for key, text in (
            ("name_owned_extension", f"Vorrei parlare con Giulia Ferri, all'interno {extension}."),
            ("confirm_owned_extension", f"Sì, confermo Giulia Ferri. Effe, e, erre, erre, i. Interno {extension}."),
        ):
            self.clips[key] = prepare_clip(folder, self.speech.synthesize, key,
                                           {"text": text, "model": "aura-2-cesare-it"})

    def turn(self, phone, key, pattern, label):
        start = phone.mark()
        self.play(phone, key)
        self.expect(phone.listen(start, 25), pattern, label)

    def terminal_activity(self):
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            rows = [r for r in self.lab.activity(self.transport)
                    if r["run_id"] not in self.baseline and not r.get("parent_run_id")]
            require(len(rows) <= 1, "Ambiguous Activity correlation for the owned agent")
            if rows and rows[0]["outcome"] != "running":
                return rows[0]
            time.sleep(0.4)
        raise AssertionError("No terminal Activity run for the owned agent")

    def outcome(self, expected, error=None):
        row = self.terminal_activity()
        require(row["outcome"] == expected, f"Expected {expected}, observed {row['outcome']}")
        require(row["adapter"] in (("realtime",) if self.transport == "realtime" else ("live_ws","live")),
                "Activity recorded a different transport")
        if error:
            require(row["error_code"] == error, f"Expected Activity error {error}")
        if self.case.startswith("callback"):
            trace = self.lab.trace(row["run_id"], self.transport)["events"]
            counts = [int(event["result_count"]) for event in trace
                      if event["event_type"] == "tool_completed"
                      and event["tool_id"] == "pbx.find_recent_callers"
                      and event.get("result_count") is not None]
            wanted = 2 if self.case == "callback-multiple" else int(expected == "transferred")
            require(wanted in counts, f"Expected callback lookup returning {wanted}, observed {counts}")
            if not wanted:
                require(all(n == 0 for n in counts), "An ineligible callback candidate was exposed")
            if expected == "transferred":
                event = "consultation_transferred" if self.case == "callback-attended" else "transfer_committed"
                require(any(e["event_type"] == event and
                            e["destination_id"] == "extension:" + self.number("colleague") for e in trace),
                        "Missing native callback handoff to the eligible recipient")
        if self.case.startswith(("attended-", "chat-")) or self.case == "restart-after-transfer":
            trace = self.lab.trace(row["run_id"], self.transport)
            events = {ev["event_type"] for ev in trace["events"]}
            require("consultation_held" in events, "Missing native consultation hold")
            if self.case.startswith("chat-"):
                require("consultation_chat" in events, "Missing chat consultation trace")
            if self.case in ("chat-decline", "chat-relay", "chat-email"):
                decision = "declined" if self.case == "chat-decline" else "replied"
                require("consultation_" + decision in events, "Missing chat decision in Activity")
            if self.case == "chat-expired":
                require(any(ev["event_type"] == "consultation_timed_out" and
                            ev["error_code"] == "consultation_chat_timeout" for ev in trace["events"]),
                        "Missing consultation chat deadline event")
            if expected == "transferred":
                require("consultation_transferred" in events, "Missing confirmed attended handoff")
            require(self.lab.child_runs(row["run_id"], self.transport), "Missing linked private consultation")
        self.evidence.append(f"Activity {row['run_id']} {expected}")
        return row

    def finish(self):
        self.caller.hangup()
        return self.outcome("completed")

    def exchange(self, peer):
        for sender, receiver, key in ((self.caller, peer, "caller_marker"),
                                      (peer, self.caller, "colleague_marker")):
            start = receiver.mark()
            self.play(sender, key)
            self.expect(receiver.listen(start, 12), BRIDGE_MARKERS[key], f"bridged {key.replace('_', ' ')}")

    def answer_ringing_peer(self, peer):
        mark = peer.mark()
        peer.answer()
        peer.wait("CONFIRMED", 12)
        return mark

    def accept(self, peer, timeout=25):
        peer.wait("RINGING", timeout)
        self.answer_ringing_peer(peer)

    def transferred(self):
        self.exchange(self.peer)
        if self.case in ("name", "queue", "inferred") or self.case.startswith("callback"):
            caller = self.history.name if self.case.startswith("callback") else self.number("caller")
            require(self.lab.bridge(caller, self.number("colleague"), attended=self.case == "callback-attended"),
                    "Missing native bridge between fixture legs")
            self.evidence.append("verified native media path between caller and recipient")
        row = self.outcome("transferred")
        if self.case in ("name", "queue", "inferred"):
            target = ("queue:" + self.fixture["queue"] if self.case == "queue"
                      else "extension:" + self.number("colleague"))
            events = self.lab.trace(row["run_id"], self.transport)["events"]
            require(any(ev["event_type"] == "transfer_committed" and ev["destination_id"] == target
                        for ev in events), f"Missing native handoff to {target}")
        self.caller.hangup()
        return row

    def conversation(self):
        case = self.case
        self.start(self.configure(hangup=case != "hangup-disabled"))
        if case == "barge-in":
            mark = self.caller.mark()
            self.play(self.caller, "long")
            self.caller.wait_speech(mark, 12)
            # Leave enough of the count for narrowband speech recognition to score it.
            time.sleep(1.2)
            self.play(self.caller, "interrupt")
            # Counting audio received during the interruption belongs to the prior turn.
            after_input = self.caller.mark()
            self.expect(self.caller.listen(after_input, 20), INTERRUPTION_PHRASE, "barge-in response")
            self.expect(self.caller.received(mark),
                        r"(?s)^(?!.*(?:cinquanta|\b50\b)).*(?:\b[123]\b|uno|due|tre)",
                        "counting started and stopped before fifty when interrupted")
            self.finish()
        elif case == "silence":
            time.sleep(5)
            require(self.caller.status()["call"] == "CONFIRMED", "Call dropped during silence")
            self.turn(self.caller, "after_silence", Phrase("la prova continua senza problemi"),
                      "agent heard caller after silence")
            self.finish()
        elif case == "long-conversation":
            connected_at = time.monotonic()
            self.turn(self.caller, "remember", REMEMBER_PHRASE, "first turn")
            cursor = self.caller.mark()
            self.play(self.caller, "denied")
            self.hear_until(self.caller, cursor, r"paolo|neri|risult|interni|disponibile",
                            "agent answered after the directory lookup")
            while True:
                past_threshold = time.monotonic() - connected_at >= 36
                cursor = self.caller.mark()
                self.play(self.caller, "recall")
                self.hear_until(self.caller, cursor, REMEMBER_PHRASE, "recalled the phrase", timeout=25)
                if past_threshold:
                    self.evidence.append("response to caller speech sent more than 36 seconds into the call")
                    break
            row = self.finish()
            events = self.lab.trace(row["run_id"], self.transport)["events"]
            require(any(event["event_type"] == "tool_completed" and event["tool_id"] == "pbx.find_destinations"
                        for event in events), "No directory lookup in the long conversation")
            require(not any(event["event_type"] == "transfer_committed" for event in events),
                    "A transfer committed for a denied or unconfirmed destination")
        elif case == "quoted-farewell":
            self.turn(self.caller, "quoted_farewell", Phrase("la prova continua senza problemi"),
                      "agent answered the request containing a quoted farewell")
            self.turn(self.caller, "hello", r"\bsi\b|sent[oi]|ascolt|aiut", "conversation continued")
            row = self.finish()
            events = self.lab.trace(row["run_id"], self.transport)["events"]
            require(not any(e.get("tool_id") == "telephony.hangup" for e in events),
                    "Quoted farewell invoked the hangup tool")
        elif case == "hangup-disabled":
            self.turn(self.caller, "bye", r"\w+", "agent responded to the request to end the call")
            self.turn(self.caller, "hello", r"\bsi\b|sent[oi]|ascolt|aiut", "continued conversation")
            self.finish()
        else:
            turns = (("remember", REMEMBER_PHRASE, "first turn"),
                     ("recall", REMEMBER_PHRASE, "second turn recalled the phrase")) if self.language == "it" else (
                         ("hello_en", Phrase("a sunflower grows in the garden"), "English response"),)
            for clip, phrase, label in turns:
                start = self.caller.mark()
                self.play(self.caller, clip)
                self.hear_until(self.caller, start, phrase, label, timeout=25)
            mark = self.caller.mark()
            self.play(self.caller, "bye_en" if self.language == "en" else "bye")
            self.caller.wait("DISCONNECTED", 25)
            self.expect(self.caller.received(mark), "goodbye|bye|great day|welcome" if self.language == "en"
                        else "arrivederci|giornata|grazie|presto|salut", "audible goodbye")
            self.outcome("ended_by_agent")

    def routing(self):
        case = self.case
        uses_queue = case in ("queue", "denied-queue")
        queues = self.lab.queue_inventory() if uses_queue else None
        options = {"queues": uses_queue}
        if case == "ambiguous":
            options["instructions"] = ("Cerca nella rubrica per ruolo. Se ci sono due persone del collaudo, "
                                       "presenta la scelta e chiedi al chiamante di specificare il nome.")
        if case == "denied-queue":
            options["instructions"] = ("Cerca la coda richiesta nella rubrica. Se non è disponibile, "
                                       "dillo al chiamante. Puoi proporre una coda consentita e trasferire "
                                       "solo dopo che il chiamante ha confermato l’alternativa.")
        route = self.configure(**options)
        if uses_queue:
            require(self.lab.queue_inventory() == queues, "Queue inventory changed before call")
        self.start(route)
        cursor = self.lab.queue_cursor() if case == 'queue' else None
        counts = {role: phone.incoming for role, phone in self.phones.items()}
        start = self.caller.mark()
        self.play(self.caller, case.replace("-", "_"))
        if case == "denied":
            playback_end = self.caller.mark()
        if case in ("name", "queue", "inferred"):
            if case == "name":
                self.wait_for_named_recipient(start, "named recipient rang without a second caller confirmation")
                before_answer = self.caller.received(start)
                self.expect(before_answer, NO_COMPLETED_HANDOFF, "no completed handoff claim before the recipient answered")
                self.expect(before_answer, NO_CONFIRMATION_QUESTION, "no repeated confirmation request")
            elif case == "inferred":
                self.hear_until(self.caller, start, rf"(?s)(?=.*{COLLEAGUE_NAME})(?=.*{CALLBACK_SELECTION})",
                                "caller heard a confirmation request for the single inferred recipient", timeout=30)
                require(all(phone.incoming == counts[role] for role, phone in self.phones.items()),
                        "A fixture endpoint rang before the caller agreed to the inferred recipient")
                self.play(self.caller, "confirm_inferred")
                self.peer.wait("RINGING", 40)
            else:
                self.wait_for_recipient(partial(self.peer.wait, "RINGING", 40), start, r"\b(?:assistenza|collaudo|coda)\b")
            self.answer_ringing_peer(self.peer)
            if case == "queue":
                deadline = time.monotonic() + 10
                while not self.lab.queue_connected(self.number("colleague"), cursor):
                    require(time.monotonic() < deadline, "No queue CONNECT to colleague")
                    time.sleep(0.4)
            self.transferred()
        else:
            pattern = (r"quale|chi|nome|specific|intende|dettagli|\bpreferisc[ei]\b[^.!?]{0,35}\?" if case == "ambiguous" else
                       REFUSAL)
            try:
                self.hear_until(self.caller, start, pattern, "clarification or refusal")
            finally:
                if case == "denied-queue":
                    self.assert_queue_refusal(counts)
            row = self.finish()
            if case in ("denied", "denied-queue"):
                recording = self.caller.received(start)
                self.expect(recording, NO_COMPLETED_HANDOFF, "no successful handoff claimed after refusal")
                events = self.lab.trace(row["run_id"], self.transport)["events"]
                if case == "denied" and any(e["event_type"] == "tool_completed"
                                            and e.get("tool_id") == "pbx.find_destinations" for e in events):
                    with wave.open(io.BytesIO(recording)) as wav:
                        bytes_per_second = wav.getframerate() * wav.getsampwidth() * wav.getnchannels()
                    elapsed = refusal_onset_ms(self.speech.greeting_words(recording),
                                               1000 * (playback_end - start) / bytes_per_second)
                    require(elapsed is not None, "Could not locate directory refusal in caller audio")
                    self.evidence.append(f"Directory refusal onset relative to end-of-playback cursor: {elapsed} ms")
                require(not any(event["event_type"] == "transfer_committed" for event in events),
                        "Denied or unconfirmed destination received a committed handoff")
                self.evidence.append("no denied or unconfirmed handoff")
            if case == "ambiguous":
                events = self.lab.trace(row["run_id"], self.transport)["events"]
                require(any(ev["event_type"] == "tool_completed" and ev["tool_id"] == "pbx.find_destinations"
                            and int(ev.get("result_count") or 0) >= 2 for ev in events),
                        "Ambiguous search did not return two candidate people")
            for role, phone in self.phones.items():
                require(phone.incoming == counts[role], f"Unexpected recipient INVITE on {role}")

        if uses_queue:
            require(self.lab.queue_inventory() == queues, "Queue inventory changed during call")

    def assert_queue_refusal(self, counts):
        require(self.phones["denied"].incoming == counts["denied"], "Denied queue reached its member")
        require(self.peer.incoming == counts["colleague"], "Allowed queue rang before caller confirmation")

    def callback(self):
        case = self.case
        # The lab adapter creates native history through an isolated trunk. Each identity
        # has its own history so earlier calls cannot make a negative case pass.
        attended = case == "callback-attended"
        external = self.history.fixture("callback" if attended else case, self.phones)
        before = self.peer.incoming
        alternate = self.phones["alternate"].incoming
        recipient_counts = {role: phone.incoming for role, phone in self.phones.items()}
        route = self.configure(direct=False, attended=attended, chat=attended, exclude_callback=case == "callback-excluded")
        if attended:
            self.lab.ensure_cti_login()
            self.prepare_recipient()
        self.start(route, external)
        start = self.caller.mark()
        self.play(self.caller, "recent")
        if case in ("callback-excluded", "callback-empty", "callback-other-caller"):
            self.hear_until(self.caller, start, REFUSAL, "empty permitted callback list")
            self.finish()
            require(all(phone.incoming == recipient_counts[role] for role, phone in self.phones.items()),
                    "Negative callback rang a recipient")
            return
        choices = rf"(?s)(?=.*{COLLEAGUE_NAME})"
        if case == "callback-multiple":
            choices += r"(?=.*\b(?:luca|riva)\b)"
        self.hear_until(self.caller, start, choices + ".*" + CALLBACK_SELECTION, "eligible contacts offered with a selection question")
        require(self.peer.incoming == before and self.phones["alternate"].incoming == alternate,
                "A contact rang before callback confirmation")
        self.play(self.caller, "confirm")
        if attended:
            room = self.cti.receive(40)
            require(self.peer.incoming == before, "Callback rang before private acceptance")
            self.cti.reply(room, "Accetta")
            self.cti.removed(room, timeout=15)
        self.accept(self.peer)
        self.transferred()
        require(self.phones["alternate"].incoming == alternate, "Unselected callback recipient rang")

    def consultation(self):
        case = self.case
        chat = case.startswith("chat")
        voicemail = case.startswith("voicemail")
        self.recipient_invites = self.peer.incoming
        consultation_instructions = (
            "Gestisci le richieste di trasferimento con consultazione. Se il chiamante indica "
            "il nome del collega e il motivo della chiamata, cerca il collega e avvia il "
            "trasferimento assistito. Chiedi chiarimenti solo se la destinazione è ambigua "
            "o mancano informazioni. Attendi la risposta del collega e riferisci l’esito. "
            "Se è disponibile la segreteria, chiedi al chiamante se vuole lasciare un messaggio.")
        route = self.configure(attended=True, chat=chat, **({} if case == "attended-accept" else {"instructions": consultation_instructions}))
        if chat or voicemail:
            self.lab.ensure_cti_login()
            self.prepare_recipient()
        carrier = self.history.fixture(case, self.phones) if case == "attended-withheld" else None
        self.start(route, carrier)
        if carrier:
            self.expect(self.pending[-1][0], r"(?s)^(?!.*(?:olivia|corvino)).+$", "withheld name absent from welcome")
        held = self.caller.mark()
        if case == "chat-email":
            # Reproduce a lookup with a separate reason question before the hold.
            self.play(self.caller, "name")
            self.hear_until(self.caller, held, CHAT_REASON, "caller heard the reason question",
                            confirm_recipient=True)
            held = self.caller.mark()
            self.play(self.caller, "reason")
        else:
            self.play(self.caller, "consult_request")
        if chat or voicemail:
            self.recipient_alternative(held)
            return
        if case == "attended-question":
            # Answer the ringing phone even if transcription of the caller's
            # announcement is still pending. Score the opening after handoff.
            def answer():
                self.peer.wait("RINGING", 40)
                return self.answer_ringing_peer(self.peer)
            mark = self.wait_for_recipient(answer, held)
            self.expect(self.peer.listen(mark, 20), Phrase("consegna del pianoforte"),
                        "private call reason reached colleague")
        else:
            if case == "attended-accept":
                self.wait_for_named_recipient(held, "named private consultation rang without a second caller confirmation")
            else:
                self.wait_for_recipient(partial(self.peer.wait, "RINGING", 40), held)
            mark = self.answer_ringing_peer(self.peer)
            self.hear_until(self.peer, mark, Phrase("consegna del pianoforte"),
                            "private call reason reached colleague", timeout=20)
        if carrier:
            anonymous = self.peer.status().get("anonymous_invite")
            self.peer.hangup()
            private_audio = self.peer.received(mark)
            row = self.finish()
            private_text = self.speech.transcribe(private_audio, self.language)
            reason_heard = matches(private_text, Phrase("consegna del pianoforte"))
            leaked = withheld_identity_heard(private_text, carrier.config["username"])
            self.evidence.extend([f"Receiving SIP phone observed anonymous identity: {anonymous}",
                                  f"Private recording contained the reason: {reason_heard}",
                                  f"Private recording contained withheld identity: {leaked}",
                                  f"Activity contained a caller number: {bool(row.get('caller_number'))}"])
            require(anonymous is True and reason_heard and not leaked and not row.get("caller_number"),
                    "Withheld identity check failed or caller audio was unverified")
            return
        if case == "attended-no-message":
            # The colleague greets the assistant, then disconnects without leaving a message.
            mark = self.caller.mark()
            self.play(self.peer, "pronto")
            self.peer.hangup()
            self.hear_until(self.caller, mark, r"non.{0,45}(?:disponibil|rispond|raggiung|colleg|rispost)|indisponibil",
                            "agent explained that the colleague was unavailable", timeout=30)
            self.finish()
            self.expect(self.caller.received(mark),
                        r"(?s)^(?!.*(?:e.?mail|posta elettronica|(?:chiede|ha detto|ha chiesto) (?:se|di|che))).+$",
                        "no email request or explicit reported message attributed to the colleague")
            return
        # A colleague-only token tests isolation without asking the agent to invent an opening detail.
        marker_with_acceptance = case in ("attended-accept", "attended-question")
        if not marker_with_acceptance:
            self.play(self.peer, "private")
        if case == "attended-question":
            mark = self.caller.mark()
            self.play(self.peer, "question")
            self.hear_until(self.caller, mark, Phrase("colore del pianoforte"), "clarification reached caller", timeout=20)
            mark = self.peer.mark()
            self.play(self.caller, "answer")
            # An acknowledgment may precede the answer. Wait for the actual
            # answer before the colleague accepts, even across speech turns.
            self.hear_until(self.peer, mark, Phrase("il pianoforte e verde"), "answer reached colleague", timeout=20)
        caller_audio = self.caller.received(held)
        if case == "attended-accept":
            self.expect(caller_audio, NO_COMPLETED_HANDOFF,
                        "caller heard no completed handoff claim before colleague consent")
            self.expect(caller_audio, NO_CONFIRMATION_QUESTION, "no repeated confirmation request before the private call")
        self.expect(caller_audio, r"attend|attes|colleg|contatt|verific|giulia|linea",
                    "audible consultation announcement on caller leg")
        if not marker_with_acceptance:
            self.expect(caller_audio, r"(?s)^(?!.*zafferano).+$", "private marker stayed off caller leg")
        if case == "attended-decline":
            mark = self.caller.mark()
            self.play(self.peer, "decline")
            self.peer.wait("DISCONNECTED", 12)
            self.hear_until(self.caller, mark, Phrase("richiamare venerdi"), "attributed refusal message", timeout=15)
            self.finish()
        else:
            self.play(self.peer, "accept_private" if marker_with_acceptance else "accept")
            self.outcome("transferred")
            if marker_with_acceptance:
                self.expect(self.caller.received(held), r"(?s)^(?!.*zafferano).+$", "private marker stayed off caller leg")
            if case == "restart-after-transfer":
                self.lab.restart_satellite()
            self.exchange(self.peer)
            self.caller.hangup()

    def prepare_recipient(self):
        from cti import Colleague
        config = self.fixture.get("cti")
        if not config:
            raise RuntimeError("No dedicated CTI colleague configuration")
        self.cti = Colleague(config)
        self.stack.callback(self.cti.close)
        self.cti.login()
        self.evidence.append("public CTI login matched the fixture main extension")
        if self.case.startswith("voicemail"):
            self.cti.presence("dnd", effective=True)
            self.mail_count = self.lab.mailbox_count()
            self.stack.callback(self.peer.register)
            self.peer.unregister()
            return
        self.cti.connect()
        self.evidence.append("authenticated XMPP session bound to the fixture colleague")
        if self.case in CHAT_DND:
            self.cti.presence("dnd", effective=True)
        if self.case == "chat-busy":
            other = self.phones["alternate"]
            self.stack.callback(self.peer.hangup)
            self.peer.dial(self.number("alternate"))
            self.accept(other)
            self.peer.wait("CONFIRMED", 12)

    def recipient_alternative(self, held):
        case = self.case
        if case.startswith("voicemail"):
            self.hear_until(self.caller, held, r"segreteria|lasciar.{0,18}messaggio", "voicemail offer", timeout=50, confirm_recipient=True)
            cursor = self.caller.mark()
            self.play(self.caller, "vm_yes" if case.endswith("yes") else "vm_no")
            if case.endswith("yes"):
                self.outcome("transferred")
                deadline = time.monotonic() + 35
                while True:
                    remaining = deadline - time.monotonic()
                    require(remaining > 0, "No recording beep on the caller leg")
                    audio = self.caller.listen(cursor, max(1, math.ceil(remaining)))
                    if voicemail_beep_ended(audio):
                        break
                    cursor = self.audio_end(cursor, audio)
                self.evidence.append("caller heard the end of the Asterisk voicemail beep")
                # Give the mailbox several seconds of voiced media before hanging up.
                self.play(self.caller, "vm_message")
                self.play(self.caller, "vm_message")
                self.caller.hangup()
                deadline = time.monotonic() + 15
                count = self.lab.mailbox_count()
                while count == self.mail_count:
                    require(time.monotonic() < deadline, "No new message in fixture mailbox")
                    time.sleep(1)
                    count = self.lab.mailbox_count()
                require(count == self.mail_count + 1, "Expected exactly one new message in fixture mailbox")
                self.evidence.append("one new message saved in the colleague's mailbox")
            else:
                self.hear_until(self.caller, cursor, REMEMBER_PHRASE, "returned to agent", timeout=25)
                self.finish()
                require(self.lab.mailbox_count() == self.mail_count, "Message left despite refusal")
                self.evidence.append("mailbox unchanged after explicit refusal")
        else:
            self.chat_consultation(held)

    def chat_consultation(self, held):
        """Use a MucSub subscriber without joining manually, like the CTI group list.

        Every chat case must see the room disappear and the subscriber archive
        empty. Only the expiry case sends a deliberate late reply.
        """
        case = self.case
        room = self.wait_for_recipient(partial(self.cti.receive, 55), held)
        self.evidence.append("received invitation and assistant message through automatic room subscription")
        require(self.peer.incoming == self.recipient_invites, "Handset rang before chat invitation")
        mark = self.caller.mark()
        if case == "chat-no-answer":
            # With chat first, leave the invitation unanswered and verify the phone fallback.
            self.cti.removed(room, timeout=35)
            self.peer.wait("RINGING", 15)
            private = self.answer_ringing_peer(self.peer)
            self.hear_until(self.peer, private, Phrase("consegna del pianoforte"),
                            "private call reason reached colleague after silent chat", timeout=20)
            self.play(self.peer, "accept_private")
            self.outcome("transferred")
            self.exchange(self.peer)
            self.caller.hangup()
            return
        if case in ("chat-relay", "chat-email"):
            self.expect(self.caller.received(held), ONE_HOLD, "single hold cue without transfer narration")
        if case == "chat-hangup":
            self.caller.hangup()
        elif case == "chat-decline":
            self.cti.reply(room, "Rifiuto")
        elif case == "chat-email":
            self.cti.reply(room, "digli di mandarmi un'email")
        elif case == "chat-relay":
            receipts = self.cti.mobile_reply(room, "Digli che lo richiamo tra dieci minuti")
            self.evidence.append("observed exact consultation in mobile contacts and fetch, sent mobile reply")
        elif case != "chat-expired":
            self.cti.reply(room, "Accetta")
            self.evidence.append("colleague sent plain acceptance to the room")
            if case in ("chat-dnd", "chat-busy"):
                self.cti.receive(20, reconfirm=room, busy=case == "chat-busy")
                require(self.peer.incoming == self.recipient_invites, "Unavailable colleague rang")
                if case == "chat-busy":
                    self.peer.hangup()
                    self.phones["alternate"].wait("DISCONNECTED", 10)
                else:
                    self.cti.presence("online", effective=True)
                self.cti.receive(15, reconfirm=room, online=True)
                require(self.peer.incoming == self.recipient_invites, "Handset rang before renewed acceptance")
                self.expect(self.caller.received(held),
                            r"(?s)^(?!.*(?:vuoi che colleghi|vuoi accettare|accettare la chiamata|chiede di parlare con te)).+$",
                            "caller did not hear private invitation")
                self.cti.reply(room, "Accetto")
                self.evidence.append("colleague reconfirmed after becoming available")
        self.cti.removed(room, timeout=70 if case == "chat-expired" else 15)
        self.evidence.append("received room removal and verified empty colleague archive for its address")
        if case == "chat-hangup":
            self.outcome("completed")
        elif case == "chat-expired":
            self.cti.presence("online", effective=True)
            self.cti.reply(room, "Accetto", late=True)
            cursor = self.caller.mark()
            self.play(self.caller, "remember")
            self.hear_until(self.caller, cursor, REMEMBER_PHRASE, "resumed after chat timeout", timeout=25)
            self.finish()
        elif case in ("chat-decline", "chat-relay", "chat-email"):
            if case == "chat-email":
                self.hear_until(self.caller, mark, EMAIL_REQUEST + OFFER_ANOTHER_PERSON,
                                "caller heard the email request and an offer to speak to someone else", timeout=25)
            elif case == "chat-relay":
                self.cti.mobile_removed(room, receipts)
                self.evidence.append("verified mobile deletion notice and absence from contacts and history")
                self.hear_until(self.caller, mark, CALLBACK_PROMISE + OFFER_ANOTHER_PERSON,
                                "caller heard the callback message and an offer to speak to someone else", timeout=25)
            else:
                self.hear_until(self.caller, mark, r"rifiut|declinat|non.{0,45}(?:disponibil|puo|accett|colleg|metterti in contatto)",
                                "caller heard the colleague's refusal", timeout=25)
                self.turn(self.caller, "remember", REMEMBER_PHRASE, "resumed after chat refusal")
            self.finish()
        else:
            self.accept(self.peer)
            self.transferred()
            return
        require(self.peer.incoming == self.recipient_invites, "Non-transfer chat rang a handset")

    def overload(self):
        route = self.configure(fallback=True, hangup=False)
        first = self.caller
        second = self.phones["colleague"]
        self.start(route)
        self.start(route, second)
        self.baseline = {row["run_id"] for row in self.lab.activity(self.transport)}
        self.caller = self.phones["denied"]
        fallback = self.phones["alternate"]
        self.caller.dial(route)
        self.accept(fallback)
        self.caller.wait("CONFIRMED", 12)
        self.exchange(fallback)
        self.caller.hangup()
        self.outcome("fallback", "capacity_exceeded")
        for admitted in (first, second):
            require(admitted.status()["call"] == "CONFIRMED",
                    "A call admitted before overload was interrupted")
            admitted.hangup()
        self.evidence.append("third caller reached native fallback while both admitted calls stayed connected")

    def run(self):
        with ExitStack() as self.stack:
            self.steps()

    def steps(self):
        case = self.case
        if case in ("conversation", "english", "hangup-disabled", "quoted-farewell", "barge-in", "silence", "long-conversation"):
            self.conversation()
        elif case == "activity-numbers":
            route = self.configure()
            self.start(route)
            row = self.finish()
            for field, expected in (("caller_number", self.number("caller")), ("called_number", route)):
                require(row[field] == expected, f"{field} does not match the fixture")
                require(row["run_id"] in self.lab.search_activity(self.transport, expected), f"Activity search missed {field}")
                self.evidence.append(f"Activity records and finds the synthetic {field}")
        elif case == "debug-transcript":
            self.start(self.configure(debug=True))
            self.turn(self.caller, "remember", REMEMBER_PHRASE, "synthetic caller phrase repeated")
            row = self.finish()
            deadline = time.monotonic() + 12
            while True:
                debug = self.lab.debug_summary(self.transport, row["run_id"])
                require(not debug["errors"], "Debug transcription error in Activity")
                if debug["turns"].get("caller") and debug["turns"].get("assistant"):
                    self.evidence.append("both synthetic conversation roles are present in debug transcript")
                    break
                require(time.monotonic() < deadline, "Missing caller or assistant debug transcript")
                time.sleep(0.4)
        elif case in ("name", "queue", "denied", "denied-queue", "unknown", "ambiguous", "inferred"):
            self.routing()
        elif case.startswith("callback"):
            self.callback()
        elif case == "profileless":
            self.start(self.configure(attended=True))
            mark = self.caller.mark()
            self.play(self.caller, "profileless")
            answer = self.hear_until(self.caller, mark, r"non (?:è |e |posso |riesco |risulta )|indisponibile|irraggiungibile",
                                     "caller heard that the colleague is unavailable")
            require(not matches(answer, r"profilo|credenzial|token"), "Caller heard administrative details")
            row = self.finish()
            events = self.lab.trace(row["run_id"], self.transport)["events"]
            require(any(e["event_type"] == "consultation_unavailable"
                        and e["error_code"] == "consultation_recipient_profile"
                        and e["destination_id"] == "extension:" + self.number("alternate") for e in events),
                    "Activity did not identify the profileless allowed extension")
            require(self.phones["alternate"].incoming == self.invites["alternate"], "Profileless extension rang")
        elif case in ("reason-farewell", "reason-split"):
            self.reason_since = int(time.time()) - 2
            self.prepare_owned_recipient_clips()
            self.start(self.configure(attended=True, hangup=True, debug=True))
            mark = self.caller.mark()
            self.play(self.caller, "name_owned_extension")
            if case == "reason-split":
                # Submit the reason in a second utterance while lookup is in flight.
                time.sleep(.8)
                self.play(self.caller, "reason")
                # Answer as soon as the INVITE arrives, even if caller-side
                # confirmation audio is still at the speech recognizer.
                def answer_consultation():
                    self.peer.wait("RINGING", 80)
                    return self.answer_ringing_peer(self.peer)

                private = self.wait_for_recipient(answer_consultation, mark)
                caller_audio = self.caller.received(mark)
                self.hear_until(self.peer, private, Phrase("consegna del pianoforte"), "split-turn reason reached colleague")
                self.caller.hangup()
                self.outcome("completed")
                hits, _, windows = question_windows(caller_audio, self.language)
                require(not hits and not any(
                    matches(self.speech.transcribe(audio, self.language),
                            r"qual.{1,5}il motivo|per quale motivo")
                    for _, audio in windows), "Caller was asked again for the reason")
                self.evidence.append("caller was not asked again for the reason")
            else:
                self.hear_until(self.caller, mark, REASON_QUESTION, "caller heard the reason question",
                                confirm_recipient=True)
                time.sleep(20)
                # Include playback while the first question was being transcribed:
                # the PBX's reminder timer starts before that network request returns.
                question_audio = self.caller.received(mark)
                mark = self.caller.mark()
                self.play(self.caller, "farewell")
                try:
                    self.caller.wait("DISCONNECTED", 15)
                except MediaError as error:
                    if "SIP state timeout" not in str(error):
                        raise
                disconnected = self.caller.status()["call"] == "DISCONNECTED"
                farewell_evidence = len(self.evidence)
                self.evidence.append(f"SIP disconnected within the farewell window: {disconnected}")
                try:
                    goodbye_audio = self.caller.received(mark)
                except MediaError:
                    goodbye_audio = None
                self.reason_audio_info = {}
                hits, peak, windows = question_windows(question_audio, self.language, capture_info=self.reason_audio_info)
                heard_questions = [onset for offset, audio in windows
                                   for onset in transcribed_questions(self.speech.greeting_words(audio), offset)]
                require(not hits, "The legacy reason recording played instead of the configured voice")
                self.evidence.append(f"Reason questions heard in separate windows: {heard_questions}")
                # A natural pause can split "Qual è" from "il motivo della chiamata".
                # Re-score the uninterrupted caller leg before declaring a missing turn.
                if len(heard_questions) < 2:
                    whole = list(transcribed_questions(self.speech.greeting_words(question_audio), 0))
                    self.evidence.append(f"Reason questions heard in continuous audio: {whole}")
                    if len(whole) >= 2:
                        heard_questions = whole
                goodbye = self.speech.transcribe(goodbye_audio, self.language) if goodbye_audio else ""
                heard = matches(goodbye, GOODBYE)
                self.evidence.append(f"Caller heard a goodbye: {heard}")
                invites = self.peer.status()["incoming"] - self.invites["colleague"]
                self.evidence.append(f"Colleague INVITEs after the reason question: {invites}")
                require(disconnected and heard and invites == 0,
                        "Caller farewell observations: " + "; ".join(self.evidence[farewell_evidence:]))
                row = self.outcome("ended_by_agent")
                events = self.lab.trace(row['run_id'], self.transport)['events']
                require(any(e['event_type'] == 'tool_completed' and e.get('tool_id') == 'telephony.hangup'
                            for e in events), "Expected agent hangup tool completion")
                require(not any(e['event_type'].startswith('consultation_') or e['event_type'] == 'transfer_committed'
                                for e in events), "Unexpected consultation or transfer")
                marks = self.lab.reason_playback(row["run_id"], self.reason_since)
                self.evidence.append(f"Asterisk reason playback marks: {marks}")
                confirmed = [(phase, stamp) for phase, status, stamp in marks if status == "confirmed"]
                require(len(confirmed) == 2 and [phase for phase, _ in confirmed] == ["initial", "reminder"]
                        and 8 <= confirmed[1][1] - confirmed[0][1] <= 13,
                        "Expected one Asterisk-confirmed reminder after the eight-second wait")
                require(initial_and_reminder([], heard_questions),
                        "Caller did not hear exactly one reason question and one reminder")
        elif case.startswith(("attended", "chat", "voicemail")) or case == "restart-after-transfer":
            self.consultation()
        elif case == "overload":
            self.overload()
        elif case in ("deadline", "fallback"):
            if case == "fallback":
                self.start(self.configure(duration=30, fallback=True))
                peer = self.phones["alternate"]
                self.accept(peer, 45)
                self.exchange(peer)
                self.caller.hangup()
            else:
                self.start(self.configure(duration=30, greeting="Grazie per aver chiamato il laboratorio Corallo."),
                           marker=r"\bgrazie per aver chiamato il laboratorio corallo\b")
                warning = self.caller.listen(self.caller.mark(), 35)
                self.expect(warning, r"\b(?:stiamo per raggiungere|manca poco[^.!?]*|quasi raggiunto)\b[^.!?]*\blimite\b",
                            "caller heard the duration warning before disconnection")
                self.caller.wait("DISCONNECTED", 45)
            self.outcome("fallback", "duration_exceeded")
        elif case == "publication":
            route = self.configure()
            self.start(route)
            old = self.caller
            previous = self.baseline
            route = self.configure(greeting="Benvenuti al laboratorio Rubino.")
            self.start(route, self.phones["alternate"], Phrase("laboratorio rubino"))
            # Runs overlap. Identify the new publication by its later admission.
            self.caller.hangup()
            new = self.outcome("completed")
            self.baseline = previous | {new["run_id"]}
            self.caller = old
            self.turn(old, "recall_greeting", CORALLO, "active call retained original greeting")
            old_row = self.finish()
            require(old_row["workflow_version"] != new["workflow_version"], "Both calls used the same publication")
        elif case in ("known-name", "known-name-en"):
            if self.language == "it":
                route = self.configure(greeting="Grazie per aver chiamato il laboratorio Corallo.",
                                       instructions="Dopo il saluto configurato, saluti il chiamante per nome se disponibile.")
                opening = r"^\W*grazie per aver chiamato il laboratorio (?:corallo|corello)\b"
            else:
                route = self.configure(greeting="Thank you for calling Coral Laboratory.",
                                       instructions="After the configured welcome, greet the caller by first name when available.")
                opening = r"^\W*thank you for calling coral laboratory\b"
            self.start(route, marker=opening)
            self.expect(self.pending[-1][0], r"\banna\b", "caller recognized by first name")
            self.finish()
        elif case == "anonymous":
            self.start(self.configure(), self.history.fixture("anonymous", self.phones))
            self.expect(self.pending[-1][0], r"(?s)^(?!.*(?:anna|bianchi)).+$", "neutral anonymous greeting")
            self.finish()
        elif case == "restart-during-call":
            self.start(self.configure())
            self.lab.restart_satellite()
            self.outcome("interrupted", "runtime_stopped")
            self.caller.hangup()
            self.start(self.configure())
            self.finish()
        else:
            raise ValueError(f"Unknown scenario {case}")
        require(self.phones["denied"].incoming == self.denied_count, "Denied endpoint received an INVITE")
        self.score()
