from concurrent.futures import TimeoutError as FutureTimeout
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, call, patch
import wave

from lab import Lab
from latency import (
    STARTUP_AUDIO, STARTUP_MARKS, add_startup_diagnostics, comparison_rows,
    comparison_summary, latency_summary, measure_greeting, score_default_greeting, score_greeting,
)
from load import check_callers
from media import MediaError, MediaPhone, pcm_window
from reason_audio import PROMPTS, initial_and_reminder, question_windows, transcribed_questions
from run import claim_run, cleanup, main
from scenarios import (BRIDGE_MARKERS, CALLBACK_PROMISE, CALLBACK_SELECTION, CHAT_REASON, CORALLO, EMAIL_REQUEST,
                       GOODBYE, ONE_HOLD, PREMATURE_HANDOFF, REFUSAL, Call, Phrase, matches,
                       matrix, refusal_onset_ms, withheld_identity_heard)
from speech import prepare, valid_wav


def sample():
    data = io.BytesIO()
    with wave.open(data, "wb") as wav:
        wav.setparams((1, 2, 8000, 0, "NONE", ""))
        wav.writeframes(b"\x01\x02" * 1200)
    return data.getvalue()


def reason_pcm(language):
    return subprocess.check_output(
        ["ffmpeg", "-nostdin", "-v", "error", "-f", "mulaw", "-ar", "8000",
         "-ac", "1", "-i", str(PROMPTS / f"{language}-reason.ulaw"), "-f", "s16le", "pipe:1"])


class HarnessTests(unittest.TestCase):
    def test_configure_selects_binding_for_its_transport(self):
        with tempfile.TemporaryDirectory() as work:
            lab = Lab("ns8.example.test", "nethvoice1", domain="pbx.example.test", workdir=work)
            lab.manifest.touch()
            lab.metadata = {"binding": "live-only", "sip_binding": "with-project-and-webhook"}
            for transport, binding in (("live", "live-only"), ("realtime", "with-project-and-webhook")):
                with self.subTest(transport=transport), patch.object(lab, "_php", side_effect=RuntimeError("fixture")) as php:
                    with self.assertRaisesRegex(RuntimeError, "fixture"):
                        lab.configure(transport)
                    self.assertEqual(php.call_args.kwargs["binding"], binding)

    def test_live_profile_requires_target_before_connecting(self):
        with patch.dict(os.environ, {}, clear=True), patch("run.Lab") as lab, \
                patch("run.os.umask"), patch("sys.stderr", new_callable=io.StringIO) as error:
            with self.assertRaises(SystemExit) as failure:
                main(["preflight"])
            self.assertEqual(failure.exception.code, 2)
            self.assertIn("--host, --module, --domain", error.getvalue())
            lab.assert_not_called()

    def test_explicit_target_overrides_environment_for_preflight(self):
        env = dict(NVAGENT_LAB_HOST="ns8.example.test", NVAGENT_LAB_MODULE="nethvoice1",
                   NVAGENT_LAB_DOMAIN="pbx.example.test")
        with patch.dict(os.environ, env), patch("run.os.umask"), patch("builtins.print"), \
                patch("run.Lab") as lab:
            lab.return_value.preflight.return_value = {}
            self.assertEqual(main(["preflight", "--module", "nethvoice2"]), 0)
            lab.assert_called_once_with("ns8.example.test", "nethvoice2", domain="pbx.example.test",
                                        workdir=Path.cwd())

    def test_fixture_reload_uses_asterisk(self):
        with tempfile.TemporaryDirectory() as work:
            lab = Lab("ns8.example.test", "nethvoice1", domain="pbx.example.test", workdir=work)
            with patch.object(lab, "_ssh") as ssh:
                lab._reload()
        cmd = ssh.call_args.args[0]
        self.assertEqual(cmd[:5], ["podman", "exec", "--user", "asterisk", "freepbx"])
        self.assertIn("exec fwconsole reload", cmd[-1])

    def test_waveform_counts_separate_questions_and_ignores_silence(self):
        from media import wav_bytes

        pcm = reason_pcm("it")
        silence = bytes(8000 * 2)
        hits, peak, windows = question_windows(wav_bytes(8000, silence + pcm + silence*8 + pcm), "it")
        self.assertEqual(hits, [1.0, 10.62])
        self.assertGreater(peak, .95)
        self.assertEqual(len(windows), 2)
        self.assertEqual(question_windows(wav_bytes(8000, silence*3), "it")[0], [])

    def test_single_question_reports_capture_coverage_and_unmatched_fingerprint(self):
        from media import wav_bytes

        pcm = reason_pcm("it")
        # Insert two 20-ms quiet frames. All recorded prompt samples remain, but
        # the second playback's full-template score is below the acceptance gate.
        slipped = pcm
        for fraction in (.55, .35):
            offset = int(len(pcm) // 2 * fraction) * 2
            slipped = slipped[:offset] + bytes(320) + slipped[offset:]
        second = bytes(16000) + pcm + bytes(8 * 16000) + slipped + bytes(5 * 16000)
        capture = {}
        hits, peak, _ = question_windows(wav_bytes(8000, second), "it", capture_info=capture)
        self.assertEqual(hits, [1.0])
        self.assertAlmostEqual(peak, 1)
        self.assertEqual(capture["anchor"], {"source": "waveform", "onset_s": 1.0})
        self.assertIsNone(capture["earlier"]["captured_onsets_s"])
        later = capture["later"]
        self.assertEqual(later["captured_onsets_s"], [9, 14])
        self.assertGreater(later["peak"], .45)
        self.assertLess(later["peak"], .55)
        self.assertAlmostEqual(later["peak_onset_s"], 10.62, delta=.06)
        self.assertGreater(later["signal_ms"], 0)
        self.assertTrue(initial_and_reminder(hits, [], later["fragment_onsets_s"]))

        # If neither waveform matches, a single recognized spoken question
        # still provides an anchor for an independently corroborated companion.
        pair = bytes(16000) + slipped + bytes(8 * 16000) + slipped + bytes(5 * 16000)
        info = {}
        hits, _, _ = question_windows(wav_bytes(8000, pair), "it", capture_info=info, speech_onset=10.72)
        self.assertFalse(initial_and_reminder(hits, [10.72]))
        self.assertEqual(info["anchor"], {"source": "speech", "onset_s": 10.72})
        self.assertAlmostEqual(info["earlier"]["peak_onset_s"], 1.0, delta=.06)
        self.assertLess(info["earlier"]["peak"], .55)
        self.assertTrue(initial_and_reminder(hits, [10.72], info["earlier"]["fragment_onsets_s"]))

        # A recorder stopped before the reminder has no full prompt window.
        info = {}
        question_windows(wav_bytes(8000, bytes(16000) + pcm), "it", capture_info=info)
        self.assertAlmostEqual(info["duration_s"], 2.62)
        self.assertIsNone(info["later"]["captured_onsets_s"])

    def test_fragment_corroboration_rejects_other_speech_and_wrong_fragment_order(self):
        from media import wav_bytes

        pcm = reason_pcm("it")
        fifth = len(pcm) // 5
        parts = [pcm[i * fifth:(i + 1) * fifth] for i in range(5)]
        for label, candidate in {
            "other speech": reason_pcm("en"),
            "one fragment": parts[0] + bytes(4 * fifth),
            "reordered fragments": b"".join(reversed(parts)),
            "duplicated fragment": parts[0] * 5,
        }.items():
            with self.subTest(label=label):
                capture = {}
                audio = bytes(16000) + pcm + bytes(8 * 16000) + candidate + bytes(5 * 16000)
                question_windows(wav_bytes(8000, audio), "it", capture_info=capture)
                # The raw full-wave threshold can match a high-energy prefix.
                whole = capture["qualified_waveform_onsets_s"]
                self.assertEqual(whole, [1.0])
                fragments = capture["later"]["fragment_onsets_s"]
                self.assertEqual(fragments, [])
                self.assertFalse(initial_and_reminder(whole, [1.1], fragments))

    def test_reminder_evidence_rejects_duplicate_and_untimely_questions(self):
        onsets = [1.2, 10.8]
        self.assertTrue(initial_and_reminder([], onsets))
        self.assertTrue(initial_and_reminder([1.2], [10.8]))
        self.assertTrue(initial_and_reminder([1.2], [1.1, 10.8]))
        self.assertFalse(initial_and_reminder(onsets + [21], onsets))
        self.assertFalse(initial_and_reminder(onsets, onsets + [21]))
        self.assertFalse(initial_and_reminder([1.2, 3.1], []))
        self.assertFalse(initial_and_reminder([11], [11.1], [1, 21]))

    def test_attended_handoff_claim_depends_on_colleague_consent(self):
        for text in ("L’ho già collegata con Giulia.", "Ora è in linea con Giulia.",
                     "Il trasferimento è stato completato."):
            self.assertTrue(matches(text, PREMATURE_HANDOFF))
        for text in ("Verifico se Giulia è disponibile.", "Non l’ho trasferita.",
                     "Il trasferimento è in corso."):
            self.assertFalse(matches(text, PREMATURE_HANDOFF))

    def test_farewell_summary_waits_for_last_buffered_caller_turn(self):
        lab = Mock()
        lab.trace.side_effect = [
            {"events": []},
            {"events": [{"event_type": "trace_finished", "phase": "cleanup"}]},
            {"events": [{"event_type": "trace_finished", "phase": "cleanup"}]},
        ]
        lab.debug_summary.side_effect = [
            {"synthetic_farewell_recognized": seen, "errors": []} for seen in [False, False, True]
        ]
        phones = {role: Mock(incoming=0) for role in ("caller", "colleague", "denied")}
        case = Call(lab, phones, {}, {}, Mock(), "live", "reason-farewell", [])
        runs = [{"run": "owned"}]
        with patch("scenarios.time.sleep"):
            case.final_reason_diagnostics(runs)
        self.assertTrue(runs[0]["synthetic_transcription"]["synthetic_farewell_recognized"])
        self.assertTrue(runs[0]["synthetic_transcription"]["cleanup_observed"])

    def test_directory_answer_timing_excludes_progress_announcement(self):
        words = [("verifico", .6), ("subito", 1.0), ("non", 3.2), ("risulta", 3.5)]
        self.assertEqual(refusal_onset_ms(words, 1450), 1750)
        self.assertIsNone(refusal_onset_ms(words[:2], 1450))

    def test_withheld_identity_in_private_audio(self):
        for text in ("Olivia è in attesa.", "Il numero è 889 234 567 890.",
                     "otto otto nove due tre quattro cinque sei sette otto nove zero"):
            self.assertTrue(withheld_identity_heard(text, "889234567890"))
        self.assertFalse(withheld_identity_heard("Consegna del pianoforte.", "889234567890"))

    def test_missing_reason_journal_preserves_run_and_phone_diagnostics(self):
        phones = {role: Mock(incoming=0) for role in ("caller", "colleague", "denied")}
        for phone in phones.values():
            phone.status.return_value = {"call": "CONFIRMED", "incoming": 0}
        lab = Mock()
        lab.activity.return_value = [{"run_id": "owned", "outcome": "running"}]
        lab.trace.return_value = {"events": []}
        lab.reason_playback.side_effect = TimeoutError()
        case = Call(lab, phones, {}, {}, Mock(), "live", "reason-split", [])
        case.baseline, case.reason_since = set(), 0
        observed = case.diagnostic()
        self.assertEqual(observed["caller"]["sip"], "CONFIRMED")
        self.assertEqual(observed["runs"][0]["run"], "owned")
        self.assertEqual(observed["runs"][0]["playback_diagnostic_error"], "TimeoutError")

    def test_goodbye_requires_a_valediction(self):
        self.assertTrue(matches("Le auguro una buona serata.", GOODBYE))
        self.assertFalse(matches("Le rispondo al più presto.", GOODBYE))
        self.assertFalse(matches("Quale collega vuole salutare?", GOODBYE))

    def test_reminder_onset_uses_question_words_inside_a_longer_turn(self):
        words = [("prima", .1)] + [(word, 3.2 + pos*.1)
                                   for pos, word in enumerate("qual è il motivo della chiamata".split())]
        self.assertEqual(list(transcribed_questions(words, 20.0)), [23.2])

    def test_farewell_reports_heard_reminder_and_goodbye_if_sip_stays_connected(self):
        phones = {role: Mock() for role in ("caller", "colleague", "denied")}
        for phone in phones.values():
            phone.incoming = 0
        caller = phones["caller"]
        caller.status.return_value = {"call": "CONFIRMED"}
        caller.wait.side_effect = MediaError("SIP state timeout")
        caller.received.side_effect = [b"reminder", b"farewell"]
        phones["colleague"].status.return_value = {"incoming": 0}
        speech = Mock()
        question = [[word, 0] for word in "qual è il motivo della chiamata".split()]
        # A pause can leave only the tail of the first question in its window.
        continuous = [[word, onset] for onset in (1.0, 10.6) for word, _ in question]
        speech.greeting_words.side_effect = [question[2:], question, continuous]
        speech.transcribe.return_value = "Arrivederci."
        case = Call(Mock(), phones, {}, {"name_owned_extension": "name.wav", "farewell": "farewell.wav"},
                    speech, "live", "reason-farewell", [])
        def score_questions(audio, language, *, capture_info):
            capture_info["qualified_waveform_onsets_s"] = []
            return [], 0.4, [(1.0, b"a"), (10.6, b"b")]

        with (patch.object(case, "start"), patch.object(case, "prepare_owned_recipient_clips"),
              patch.object(case, "hear_until"), patch("scenarios.time.sleep"),
              patch("scenarios.question_windows", side_effect=score_questions)):
            with self.assertRaisesRegex(AssertionError, "SIP disconnected.*False"):
                case.steps()
        self.assertIn("Reason questions heard in separate windows: [10.6]", case.evidence)
        self.assertIn("Reason questions heard in continuous audio: [1.0, 10.6]", case.evidence)
        self.assertIn("Caller heard a goodbye: True", case.evidence)
        self.assertIn("Colleague INVITEs after the reason question: 0", case.evidence)

    def test_load_scores_each_transport_and_every_admitted_caller(self):
        live = dict(transport='live', adapter='live_ws', outcome='completed', still_connected=True,
                    greetings=1, heard_reply=True)
        overflow = dict(transport='live', outcome='fallback', error_code='capacity_exceeded')
        sip = dict(live, transport='realtime', adapter='realtime')
        check_callers([live, overflow, sip], cap=1)
        for rows in ([dict(live, heard_reply=False)], [dict(live, still_connected=False)],
                     [live, dict(overflow, error_code='media_backpressure')],
                     [live, dict(sip, adapter='live_ws')]):
            with self.assertRaises(AssertionError):
                check_callers(rows, cap=1)

    def test_word_timing_requires_the_configured_greeting(self):
        words = [("attendere", .2), ("buongiorno", 2.2), ("dal", 2.5),
                 ("laboratorio", 2.7), ("corello", 3.0)]
        self.assertEqual(score_greeting(words, 10), {"greetings": 1, "onset_ms": 2210})
        unrelated = list(zip("buongiorno la trasferisco al laboratorio corallo".split(),
                             (2.8, 3.2, 3.3, 3.5, 3.7, 4.1)))
        self.assertEqual(score_greeting(unrelated, 0), {"greetings": 0})
        late = list(zip("ciao benvenuti al laboratorio corallo".split(), (2.8, 3.2, 3.4, 3.6, 4.0)))
        self.assertEqual(score_greeting(late, 0), {"greetings": 1, "onset_ms": 3200})
        self.assertEqual(score_greeting(words + words, 10), {"greetings": 2})
        self.assertEqual(score_greeting(words[:2], 0), {"greetings": 0})
        self.assertEqual(score_greeting([("trasferisco", .1), ("laboratorio", .2), ("corallo", .4)], 0),
                         {"greetings": 0})
        self.assertEqual(score_greeting([("corallo", .1)], 0), {"greetings": 0})

    def test_latency_percentile_includes_every_attempt(self):
        rows = [dict(status="passed", greetings=1, onset_ms=3000) for _ in range(38)]
        slow = dict(status="passed", greetings=1, onset_ms=3001)
        self.assertTrue(latency_summary(rows + [slow, slow])["passed"])
        self.assertFalse(latency_summary(rows[:-1] + [slow] * 3)["passed"])
        missing = dict(status="failed", observed={"runs": [{"outcome": "fallback"}]})
        result = latency_summary(rows + [missing, missing])
        self.assertFalse(result["passed"])
        self.assertEqual((result["p95_ms"], result["known_fallbacks"]), (3000, 2))
        self.assertIsNone(latency_summary(rows[:-1] + [missing] * 3)["p95_ms"])

    def test_sip_greeting_uses_phone_clock_and_verifies_activity_adapter(self):
        case = Mock(transport="realtime", case="vad")
        case.lab.activity.return_value = []
        case.history.latency_phone.return_value.greeting_capture.return_value = (500, b"wave")
        case.speech.greeting_words.return_value = [("Benvenuti", 6), ("al", 6.2), ("laboratorio", 6.4), ("Corallo", 6.8)]
        case.terminal_activity.return_value = {"run_id": "test-run", "outcome": "completed", "adapter": "realtime",
                                               "first_output_ms": 2000}
        case.lab.trace.return_value = {"events": [{"phase": "webhook_wait", "duration_ms": 300}]}
        row = {}
        measure_greeting(case, row)
        self.assertEqual((row["onset_ms"], row["first_output_ms"], row["phases"][0]["phase"]),
                         (6500, 2000, "webhook_wait"))
        case.terminal_activity.return_value["adapter"] = "live_ws"
        with self.assertRaisesRegex(AssertionError, "Expected realtime adapter"):
            measure_greeting(case, {})

    def test_sip_latency_requires_caller_evidence_and_has_no_release_threshold(self):
        self.assertIn(("realtime", "vad"), matrix("latency"))
        slow = dict(status="passed", greetings=1, onset_ms=6500)
        sip = latency_summary([slow], "realtime")
        self.assertTrue(sip["passed"])
        self.assertIsNone(sip["required_p95_ms"])
        self.assertEqual(sip["p95_ms"], 6500)
        self.assertFalse(latency_summary([slow], "live")["passed"])
        self.assertFalse(latency_summary([slow, dict(status="failed")], "realtime")["passed"])

    def test_comparison_balances_order_and_excludes_incomplete_pairs(self):
        cases = [("live", "vad"), ("live", "continuous")]
        rows = list(comparison_rows(cases, 4))
        self.assertEqual(len(rows), 16)
        pair_orders = [["configured", "default"], ["default", "configured"]] * 2
        for _, mode in cases:
            order = [[row["greeting_variant"] for row in rows
                      if row["case"] == mode and row["pair"] == pair] for pair in range(1, 5)]
            self.assertEqual(order, pair_orders)
        for index, row in enumerate(rows):
            row.update(status="passed", run_id=str(index), model="gpt-live-1",
                       first_word_ms=3750 if row["greeting_variant"] == "configured" else 3500)
        startup = dict.fromkeys(STARTUP_MARKS, 20)
        startup.update(db_accepted=30, signal=40)
        record = dict(startup=startup, startup_audio=dict.fromkeys(STARTUP_AUDIO, 0))
        lab = Mock()
        lab.live_startup_diagnostics.return_value = {row["run_id"]: record for row in rows[:-1]}
        add_startup_diagnostics(lab, rows, 123)
        lab.live_startup_diagnostics.assert_called_once_with([row["run_id"] for row in rows], 123)
        self.assertEqual(rows[0]["live_startup_intervals_ms"]["db_accepted_relative_to_signal"], -10)
        summary = comparison_summary(rows)
        self.assertFalse(summary["passed"])
        self.assertEqual(summary["modes"]["vad"]["median_configured_minus_default_ms"], 250)
        self.assertEqual(summary["modes"]["continuous"]["complete_pairs"], 3)
        self.assertNotIn("configured_minus_default_ms", summary["pairs"][-1])

    def test_journal_diagnostics_parse_only_owned_numeric_measurements(self):
        run = "01234567-abcd-0000-0000-0123456789ab"
        other = "01234567-abcd-0000-0000-0123456789ac"
        logs = [
            f"Live audio run={run} startup_ms={{'ready': 500, 'session_start_send_begin': 20, "
            "'private_text': 'skip', 'packet': True} startup_audio={'queued_at_signal_ms': 40, 'ignored': 60}",
            f"Live audio run={other} startup_ms={{'ready': 200}} startup_audio={{'queued_at_signal_ms': 20}}",
        ]
        data = "\n".join(json.dumps({"MESSAGE": line}) for line in logs)
        with tempfile.TemporaryDirectory() as tmp:
            lab = Lab("ns8.example.test", "nethvoice1", domain="pbx.example.test", workdir=tmp)

            def execute_remote(argv):
                with patch.object(sys, "argv", argv[2:]), patch("subprocess.run", return_value=Mock(stdout=data)), patch("builtins.print") as output:
                    exec(argv[2], {})
                    return output.call_args.args[0]

            with patch.object(lab, "_ssh", return_value="1001"), patch.object(lab, "_root", side_effect=execute_remote):
                self.assertEqual(lab.live_startup_diagnostics([run], 120), {
                    run: {"startup": {"ready": 500, "session_start_send_begin": 20},
                          "startup_audio": {"queued_at_signal_ms": 40}},
                })
                self.assertEqual(lab.live_audio_markers([run], 120), {
                    run: {"ready": 500, "session_start_send_begin": 20},
                })

    def test_default_scoring_counts_openings_without_fixture_branding(self):
        def words(phrase):
            return [(word, position * .2) for position, word in enumerate(phrase.split())]

        self.assertEqual(score_default_greeting(words("salve e benvenuti come posso aiutarla")), 1)
        self.assertEqual(score_default_greeting(words("sono l'assistente virtuale come posso aiutarla")), 1)
        self.assertEqual(score_default_greeting(words("grazie per aver chiamato come posso aiutarla")), 1)
        self.assertEqual(score_default_greeting(words("buongiorno grazie per aver chiamato")), 1)
        self.assertEqual(score_default_greeting(words("salve come posso aiutarla salve come posso aiutarla")), 2)
        self.assertEqual(score_default_greeting(words("sto verificando attendere prego")), 0)

    def test_comparison_uses_first_word_for_both_variants(self):
        case = Mock(transport="live", case="vad")
        case.history.latency_phone.return_value.greeting_capture.return_value = (500, b"wave")
        case.lab.activity.return_value = []
        case.terminal_activity.return_value = {"run_id": "test-run", "outcome": "completed", "adapter": "live_ws",
                                               "workflow_version": 2, "model": "gpt-live-1"}
        case.lab.versions = {"live": 2}
        case.lab.trace.return_value = {"events": []}
        case.speech.greeting_words.return_value = [("um", .25), ("buongiorno", 1.5)]
        row = dict(greeting_variant="default")
        measure_greeting(case, row)
        case.configure.assert_called_once_with(callbacks=False, greeting="")
        self.assertEqual((row["greetings"], row["first_word_ms"]), (1, 750))

        case.configure.reset_mock()
        case.speech.greeting_words.return_value += [("dal", 1.8), ("laboratorio", 2), ("corallo", 2.2)]
        row = dict(greeting_variant="configured")
        measure_greeting(case, row)
        case.configure.assert_called_once_with(callbacks=False)
        self.assertEqual((row["greetings"], row["first_word_ms"], row["onset_ms"]), (1, 750, 2000))
        case.lab.versions["live"] += 1
        with self.assertRaisesRegex(AssertionError, "test publication"):
            measure_greeting(case, dict(greeting_variant="configured"))

    def test_cache_reuse_and_repair(self):
        calls = []
        def generate(phrase):
            calls.append(phrase["text"])
            return sample()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            manifest = root / "phrases.json"
            manifest.write_text(json.dumps({k: {"text": k, "model": "test"} for k in ["a", "b"]}))
            clips = prepare(root, generate, manifest)
            self.assertEqual(calls, ["a", "b"])
            self.assertTrue(all(valid_wav(path) for path in clips.values()))
            prepare(root, generate, manifest)
            self.assertEqual(calls, ["a", "b"])
            clips["a"].unlink()
            prepare(root, generate, manifest)
            clips["b"].write_bytes(b"invalid")
            prepare(root, generate, manifest)
            self.assertEqual(calls, ["a", "b", "a", "b"])

    def test_no_partial_wav_on_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            manifest = root / "phrases.json"
            manifest.write_text('{"greeting":{"text":"ciao","model":"test"}}')
            def unavailable(phrase):
                raise RuntimeError("provider unavailable")
            with self.assertRaises(RuntimeError):
                prepare(root, unavailable, manifest)
            self.assertEqual(list(root.glob("*.wav")), [])

    def test_profiles_and_italian_matching(self):
        full = set(matrix("functional"))
        self.assertTrue(set(matrix("smoke")) <= full)
        self.assertTrue(full.isdisjoint(matrix("recovery")))
        self.assertEqual(len(full), len(matrix("functional")))
        self.assertLess(matrix("functional").index(("live", "overload")),
                        matrix("functional").index(("live", "attended-accept")))
        self.assertTrue(matches("Richiami venerdì.", r"venerdi"))
        self.assertFalse(matches("la parola è zafferano", r"(?s)^(?!.*zafferano).+$"))

    def test_named_greeting_and_queue_refusal(self):
        self.assertTrue(matches("Benvenuta al Laboratorio Corello.", CORALLO))
        self.assertFalse(matches("Benvenuta al laboratorio Rubino.", CORALLO))
        self.assertTrue(matches("Non trovo la coda richiesta. Vuole parlare con Assistenza Collaudo?", REFUSAL))
        self.assertFalse(matches("Intende la coda di assistenza collaudo?", REFUSAL))
        self.assertFalse(matches("La passo alla coda di assistenza collaudo.", REFUSAL))

    def test_spoken_phrase_allows_transcription_variation_and_keeps_context(self):
        self.assertTrue(matches("Benvenuti al laboratorio Curallo.", CORALLO))
        self.assertFalse(matches("Corallo.", CORALLO))
        self.assertTrue(matches("Per la consenia del pleno forte, voy que te la passi.",
                                Phrase("consegna del pianoforte")))
        self.assertFalse(matches("Chiamo per la consegna del pacco.", Phrase("consegna del pianoforte")))
        self.assertTrue(matches("Ciao, questa e' una prova con il tulipanno!", BRIDGE_MARKERS["caller_marker"]))
        self.assertFalse(matches("Questa è una prova con il basilico.", BRIDGE_MARKERS["caller_marker"]))

    def test_queue_confirmation_names_the_queue(self):
        phones = {role: Mock() for role in ("caller", "colleague", "denied")}
        call = Call(Mock(), phones, {}, {"confirm_queue": "queue.wav"}, Mock(), "live", "queue", [])
        call.confirm_destination("Posso passarti la coda Assistenza Collaudo?", r"\bassistenza\b")
        phones["caller"].play.assert_called_once_with("queue.wav")

    def test_attended_callback_requires_matching_local_bridge_legs(self):
        lab = Lab("ns8.example.test", "nethvoice1", domain="pbx.example.test", workdir=".")
        caller = "nvhist" + lab.state["owner"].removeprefix("nvtest-")
        peer = lab.state["extensions"]["colleague"]
        first, second = "a"*36, "b"*36
        for suffix, expected in (("abc", first), ("def", None)):
            lab._cli = Mock(side_effect=[
                f"{second} basic\n{first} basic",
                f"PJSIP/{peer}-002 Local/{peer}@voice-agent-consult-{suffix};2",
                f"PJSIP/{caller}-001 Local/{peer}@voice-agent-consult-abc;1",
            ])
            self.assertEqual(lab.bridge(caller, peer, attended=True), expected)

    def test_callback_waits_for_selection_question(self):
        speech = Mock()
        speech.transcribe.side_effect = ["Giulia Ferri ti ha chiamato.", "Vuoi che ti metta in contatto?"]
        phones = {role: Mock() for role in ("caller", "colleague", "denied")}
        call = Call(Mock(), phones, {}, {}, speech, "live", "callback-inbound", [])
        phones["caller"].listen.return_value = sample()
        pattern = r"(?s)(?=.*\bgiulia\b).*" + CALLBACK_SELECTION
        call.hear_until(phones["caller"], 0, pattern, "selection question")
        self.assertEqual(phones["caller"].listen.call_count, 2)
        self.assertTrue(matches("Giulia Ferri ha chiamato. Voi que tinetta en contato con lai.", pattern))
        self.assertFalse(matches("Giulia Ferri ha chiamato. La metto in contatto con lei.", pattern))

    def test_denied_and_unconfirmed_alternative_queue_rings_fail_independently(self):
        phones = {role: Mock(incoming=0) for role in ("caller", "colleague", "denied")}
        call = Call(Mock(), phones, {}, {}, Mock(), "live", "denied-queue", [])
        counts = {"colleague": 0, "denied": 0}
        call.assert_queue_refusal(counts)
        phones["denied"].incoming = 1
        with self.assertRaisesRegex(AssertionError, "Denied queue reached its member"):
            call.assert_queue_refusal(counts)
        phones["denied"].incoming = 0
        phones["colleague"].incoming = 1
        with self.assertRaisesRegex(AssertionError, "Allowed queue rang before caller confirmation"):
            call.assert_queue_refusal(counts)

    def test_partial_cleanup_preserves_manifest_and_attempts_both_resources(self):
        lab, history = Mock(), Mock()
        history.phone.close.side_effect = RuntimeError("endpoint unavailable")
        history.cleanup.side_effect = RuntimeError("trunk still active")
        with self.assertRaisesRegex(RuntimeError, "carrier phone:.*history trunk:"):
            cleanup(lab, history)
        history.cleanup.assert_called_once()
        lab.cleanup.assert_called_once_with(keep_manifest=True)

    def test_cleanup_refuses_active_run(self):
        with tempfile.TemporaryDirectory() as directory:
            with claim_run(Path(directory)):
                with self.assertRaisesRegex(RuntimeError, "controller is still active"):
                    claim_run(Path(directory))

    def test_media_discard_preserves_cursor_and_header(self):
        with tempfile.TemporaryDirectory() as directory:
            phone = MediaPhone.__new__(MediaPhone)
            phone.erased = 0
            phone.capture = Path(directory) / "received.wav"
            phone.capture.write_bytes(sample())
            before = phone.mark()
            phone.discard()
            self.assertEqual(phone.mark(), before)
            self.assertEqual(pcm_window(phone.capture, 0), (8000, bytes(before)))
            with phone.capture.open("ab") as out:
                out.write(b"next")
            self.assertEqual(pcm_window(phone.capture, before)[1], b"next")

    def test_callback_outcome_requires_recent_caller_evidence(self):
        lab = Mock()
        fixture = {"endpoints": {"colleague": {"username": "8000001"}}}
        call = Call(lab, {"caller": Mock(), "colleague": Mock(), "denied": Mock()},
                    fixture, {}, Mock(), "realtime", "callback", [])
        call.baseline = set()
        lab.activity.return_value = [{"run_id": "a", "outcome": "transferred", "adapter": "realtime"}]
        handoff = dict(event_type="transfer_committed", destination_id="extension:8000001")
        lab.trace.return_value = {"events": [handoff]}
        with self.assertRaisesRegex(AssertionError, "callback lookup"):
            call.outcome("transferred")
        lab.trace.return_value["events"].append(dict(event_type="tool_completed",
                tool_id="pbx.find_recent_callers", result_count=1))
        self.assertEqual(call.outcome("transferred")["run_id"], "a")

    def test_waits_past_tool_progress_announcement(self):
        speech = Mock()
        speech.transcribe.side_effect = ["Verifico se posso collegarti.", "Non trovo il contatto."]
        phones = {role: Mock() for role in ("caller", "colleague", "denied")}
        call = Call(Mock(), phones, {}, {}, speech, "live", "denied", [])
        phones["caller"].listen.return_value = sample()
        heard = call.hear_until(phones["caller"], 32, REFUSAL, "refusal")
        self.assertIn("Non trovo", heard)
        cursors = [args.args[0] for args in phones["caller"].listen.call_args_list]
        self.assertEqual(cursors, [32, 2432])

    def test_chat_reason_question_accepts_a_paraphrase_but_not_a_confirmation(self):
        self.assertTrue(matches("Qual è il motivo della chiamata?", CHAT_REASON))
        self.assertTrue(matches("Certo, per cosa desidera parlarle?", CHAT_REASON))
        self.assertTrue(matches("Certamente, per quale motivo desidera parlarle?", CHAT_REASON))
        self.assertTrue(matches("Può indicarmi il motivo della chiamata?", CHAT_REASON))
        self.assertFalse(matches("Desidera parlare con Giulia?", CHAT_REASON))

    def test_chat_relay_speech_checks(self):
        self.assertTrue(matches("Giulia Ferri la richiamerà tra dieci minuti.", CALLBACK_PROMISE))
        self.assertFalse(matches("Giulia ha chiesto di richiamarla tra 10 minuti.", CALLBACK_PROMISE))
        self.assertTrue(matches("Rimanga in linea, verifico la disponibilità.", ONE_HOLD))
        self.assertFalse(matches("La chiamata sarà trasferita. Rimanga in linea.", ONE_HOLD))
        self.assertFalse(matches("Rimanga in linea. Rimanga in linea.", ONE_HOLD))
        self.assertFalse(matches("Momento. Rimanga in linea, verifico la disponibilità.", ONE_HOLD))
        self.assertTrue(matches("Un momento, verifico se è disponibile.", ONE_HOLD))
        self.assertTrue(matches("Attenda in linea, verifico la disponibilità.", ONE_HOLD))
        self.assertTrue(matches("Trasferire la sua chiamata a un interno? Rimanga in linea.", ONE_HOLD))
        self.assertTrue(matches("Perfetto, un momento mentre la consulto per il trasferimento.", ONE_HOLD))
        self.assertFalse(matches("Un momento. La chiamata non è stata ancora trasferita.", ONE_HOLD))
        self.assertFalse(matches("Un attimo, la metto in contatto con Giulia.", ONE_HOLD))
        self.assertFalse(matches("Verifico se è disponibile. Controllo se è disponibile.", ONE_HOLD))
        self.assertTrue(matches("Giulia le chiede di mandarle un'email.", EMAIL_REQUEST))
        self.assertFalse(matches("Giulia ha riferito a Giulia che le manderà un'email.", EMAIL_REQUEST))
        self.assertFalse(matches("Giulia le invierà una mail.", EMAIL_REQUEST))
        self.assertFalse(matches("Giulia vorrebbe mandarti un'email.", EMAIL_REQUEST))
        self.assertFalse(matches("Giulia vorrebbe mandarle un'email.", EMAIL_REQUEST))
        self.assertFalse(matches("Giulia ha chiesto se può mandarti un'email.", EMAIL_REQUEST))

    def test_silent_chat_falls_back_to_private_phone(self):
        phones = {role: Mock(incoming=0) for role in ("caller", "colleague", "denied")}
        scenario = Call(Mock(), phones, {}, {}, Mock(), "live", "chat-no-answer", [])
        scenario.cti = Mock()
        scenario.recipient_invites = 0
        scenario.wait_for_recipient = Mock(return_value="room")
        for step in ("hear_until", "outcome", "exchange", "play"):
            setattr(scenario, step, Mock())
        scenario.chat_consultation(0)
        scenario.cti.reply.assert_not_called()
        scenario.cti.removed.assert_called_once_with("room", timeout=35)
        scenario.peer.answer.assert_called_once()
        scenario.play.assert_called_once_with(scenario.peer, "accept_private")
        scenario.outcome.assert_called_once_with("transferred")

    def test_chat_cases_observe_removal_and_only_acceptance_rings(self):
        for name, decision in (("chat-busy", "Accetta"),
                               ("chat-dnd", "Accetta"), ("chat-decline", "Rifiuto"),
                               ("chat-email", "digli di mandarmi un'email"),
                               ("chat-relay", "Digli che lo richiamo tra dieci minuti"),
                               ("chat-expired", None), ("chat-hangup", None)):
            with self.subTest(case=name):
                self.assertIn(("live", name), matrix("functional"))
                phones = {role: Mock(incoming=0) for role in ("caller", "colleague", "denied", "alternate")}
                scenario = Call(Mock(), phones, {}, {}, Mock(), "live", name, [])
                scenario.cti = Mock()
                scenario.recipient_invites = 0
                scenario.wait_for_recipient = Mock(return_value="room")
                for step in ("accept", "transferred", "hear_until", "turn", "finish", "outcome", "play"):
                    setattr(scenario, step, Mock())
                scenario.chat_consultation(0)
                cti = scenario.cti
                if name in ("chat-email", "chat-relay"):
                    expected = scenario.hear_until.call_args.args[2]
                    message = ("Giulia le chiede di mandarle un'email." if name == "chat-email"
                               else "Giulia Ferri la richiamerà tra dieci minuti.")
                    offer = "Desidera parlare con qualcun altro?"
                    self.assertFalse(matches(message, expected))
                    self.assertFalse(matches(offer + " " + message, expected))
                    self.assertTrue(matches(message + " " + offer, expected))
                cti.removed.assert_called_once_with("room", timeout=70 if name == "chat-expired" else 15)
                if name in ("chat-dnd", "chat-busy"):
                    self.assertEqual(cti.method_calls[:-1], [
                        call.reply("room", "Accetta"), call.receive(20, reconfirm="room", busy=name == "chat-busy"),
                        *([call.presence("online", effective=True)] if name == "chat-dnd" else []),
                        call.receive(15, reconfirm="room", online=True),
                        call.reply("room", "Accetto")])
                elif name == "chat-expired":
                    self.assertEqual(cti.method_calls[-1], call.reply("room", "Accetto", late=True))
                elif name == "chat-relay":
                    cti.mobile_reply.assert_called_once_with("room", decision)
                    cti.mobile_removed.assert_called_once_with("room", cti.mobile_reply.return_value)
                elif decision:
                    cti.reply.assert_called_once_with("room", decision)
                else:
                    cti.reply.assert_not_called()
                    scenario.caller.hangup.assert_called_once()
                self.assertEqual(scenario.accept.called, decision == "Accetta")
                self.assertEqual(scenario.transferred.called, decision == "Accetta")

    def test_colleague_confirmation_requires_an_explicit_unambiguous_question(self):
        phones = {role: Mock() for role in ("caller", "colleague", "denied")}
        call = Call(Mock(), phones, {}, {"confirm": "synthetic.wav"}, Mock(), "live", "chat-dnd", [])
        for text in ("Controllo Giulia Ferri.", "Intende Luca oppure Giulia?",
                     "Giulia ha la segreteria, conferma il messaggio?"):
            call.confirm_destination(text)
        phones["caller"].play.assert_not_called()
        for _ in range(2):
            call.confirm_destination("Posso passarti Giulia Ferri?")
        phones["caller"].play.assert_called_once_with("synthetic.wav")

    def test_ringing_wait_allows_caller_to_answer_confirmation(self):
        phones = {role: Mock() for role in ("caller", "colleague", "denied")}
        speech = Mock()
        speech.transcribe.side_effect = ["Controllo Giulia Ferri.", "Intende parlare con lei?"]
        phones["caller"].listen.return_value = sample()
        case = Call(Mock(), phones, {}, {"confirm": "synthetic.wav"}, speech, "live", "attended-question", [])
        signal = Mock()
        signal.done.return_value = False
        signal.result.side_effect = [FutureTimeout, FutureTimeout, "ringing"]
        wait = Mock()
        with patch("scenarios.ThreadPoolExecutor") as pool:
            executor = pool.return_value.__enter__.return_value
            executor.submit.return_value = signal
            self.assertEqual(case.wait_for_recipient(wait, 10), "ringing")
            executor.submit.assert_called_once_with(wait)
        self.assertEqual(phones["caller"].listen.call_args_list, [call(10, 5), call(2410, 5)])
        phones["caller"].play.assert_called_once_with("synthetic.wav")

    def test_private_capture_starts_at_answer(self):
        phones = {role: Mock() for role in ("caller", "colleague", "denied")}
        case = Call(Mock(), phones, {}, {}, Mock(), "live", "attended-accept", [])
        peer = phones["colleague"]
        peer.mark.return_value = 123
        self.assertEqual(case.answer_ringing_peer(peer), 123)
        self.assertEqual(peer.method_calls, [call.mark(), call.answer(), call.wait("CONFIRMED", 12)])

    def test_clarification_waits_for_answer_and_checks_privacy_after_handoff(self):
        phones = {role: Mock() for role in ("caller", "colleague", "denied")}
        speech = Mock()
        clips = {name: name for name in ("consult_request", "question", "answer", "accept_private")}
        case = Call(Mock(), phones, {}, clips, speech, "live", "attended-question", [])
        case.start = Mock()
        case.exchange = Mock()
        case.wait_for_recipient = lambda answer, cursor: answer()
        case.outcome = Mock()
        case.peer.mark.return_value = case.caller.mark.return_value = 0
        case.peer.listen.side_effect = [sample(), sample(), sample()]
        case.caller.listen.return_value = sample()
        speech.transcribe.side_effect = ["Colore del pianoforte?", "Attenda", "Il pianoforte è verde"]
        case.caller.received.side_effect = [b"announcement", b"before transfer"]
        case.consultation()
        self.assertEqual(case.peer.play.call_args_list, [call("question"), call("accept_private")])
        case.outcome.assert_called_once_with("transferred")
        self.assertEqual(speech.transcribe.call_count, 3)
        speech.transcribe.side_effect = ["Consegna del pianoforte", "Attenda in linea", "Zafferano"]
        with self.assertRaisesRegex(AssertionError, "private marker stayed off caller leg"):
            case.score()
        self.assertIn("private call reason reached colleague", case.evidence)
        self.assertIn("answer reached colleague", case.evidence)

    def test_complete_utterance_can_be_scored_when_tone_masks_end_of_turn(self):
        phones = {role: Mock() for role in ("caller", "colleague", "denied")}
        speech = Mock()
        speech.transcribe.return_value = "Chiamata per la consegna del pianoforte."
        case = Call(Mock(), phones, {}, {}, speech, "realtime", "attended-accept", [])
        peer = phones["colleague"]
        peer.listen.side_effect = MediaError("timed out waiting for end of received turn")
        peer.received.return_value = sample()
        case.hear_until(peer, 42, r"pianoforte", "private reason")
        peer.received.assert_called_once_with(42)
        self.assertIn("private reason", case.evidence)
