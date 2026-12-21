# Voice agents testing

Attended transfer requires matching runtime, CTI and gateway images plus live
acceptance. See [configuration, integration status and the synthetic Local
channel probe](voice-agents-attended-transfer.md) before running staging tests.

Use Python **3.12** (images pin 3.12.13), PHP with pdo_mysql/mbstring/sodium,
Docker and the supported Node version from the UI lockfile. No vendor credentials
are needed for local tests. Run the commands from the NethVoice repository root.

```sh
# With an isolated Python 3.12 environment active:
python satellite/tools/verify-agent-lock.py
python -m pip install --require-hashes --only-binary=:all: -r satellite/requirements-agent.hashes.txt
python -m pip install -c satellite/requirements-agent.lock -r satellite/requirements.txt -r satellite/requirements-dev.txt
python -m pip check
(cd satellite && python -m pytest -o addopts='' tests -q)

# M0_PYTHON can select the same isolated interpreter:
M0_PYTHON=/path/to/venv/bin/python freepbx/tests/agents/run-foundation.sh
php freepbx/var/www/html/freepbx/admin/modules/satellite/tests/run_transcription_tests.php

# Consultation rooms, DND event delivery and call runner
(cd ejabberd && go test -race ./... && go vet ./...)
(cd nethcti-server/root/usr/lib/node/nethcti-server && \
  npm ci --legacy-peer-deps --prefix packages/astproxy && \
  node plugins/com_astproxy_rest/test/dnd.js && \
  node packages/astproxy/test/initialization.js)
python3 -m unittest discover -s tests/voice-agents-e2e -p 'test_*.py'

cd freepbx/agents-ui
npm ci
npm run type-check
npm run lint
npm run format
npm test
npm run build
npm run test:browser
```

The foundation harness creates only disposable databases. It tests unsupported
development-state rejection before writes, interrupted setup, repeat preservation,
immutable publications/catalog, optimistic concurrency, native destination hooks,
per-agent routing/callback grants, retention, encrypted transcripts, separate DB
accounts and restore. It also runs paired PHP/Python contracts, provider emulators,
ARI ownership and confirmed transfers, compact native CDR/CEL identifiers and
restart recovery. Set `M0_REST_AUTOLOAD` to the installed REST Composer autoloader
to include authentication/CSRF HTTP cases. Set `VOICE_AGENT_EXTENSIONS_FILE` to
the pinned FreePBX `extensions.class.php` for native dialplan checks. Missing
optional integrations are reported explicitly. Do not run against a PBX database.

Verify the application with both transcription flags off, each flag separately
on, both on, and SIGTERM/SIGINT shutdown. Tests also cover transcription startup
retry, endpoint isolation and cancellation/reaping of per-request workers.

Run `BUILD_IMAGES=satellite bash build-images.sh` to build `nethvoice-satellite`
from the checked-out `satellite/` directory. Use the Satellite and FreePBX images
from the same NethVoice build. The source tag tracks changes to `satellite/` and
`build-images.sh`.
Build the FreePBX image with its isolated UI build stage. Inspect final images
for source maps, development helpers, tests, environment files and dependencies.

Staging uses a disposable instance and bounded synthetic call stimuli. Capture a
protected backup, verify zero calls, install the exact image pair, recreate agent
settings through PHP REST/Service and native PBX APIs, then check approved/denied
transfers, callback evidence, hangup, fallback, restart recovery and monitoring.
Record real-provider protocol/media measurements separately from human audio
checks. Synthetic emulators alone never establish live telephony acceptance.

The foundation harness isolates its fixtures from transcription and needs only
the agent runtime/test requirements. Transcription and its Prometheus metrics
remain covered separately with their own dependencies. Set `TMPDIR` to a private
writable directory when the host temporary filesystem has a quota.

## Live agent call suite

Use the repository [NethVoice agent E2E skill](../.agents/skills/nethvoice-agent-e2e/SKILL.md)
for real OpenAI calls and Italian and English Deepgram fixtures on the authorized lab.
Run the [Python entry point](../tests/voice-agents-e2e/run.py) from the directory where
you want the generated WAV files. The default profile is the full functional suite.
Use `list` to see the cases locally or `smoke` for the two-transport conversation check.
For commands that access the PBX, set `NVAGENT_LAB_HOST` to its NS8 SSH
destination, `NVAGENT_LAB_MODULE` to its module instance and
`NVAGENT_LAB_DOMAIN` to its FreePBX domain on the controller. Each command
can also select the lab with `--host`, `--module` and `--domain`.

To test with module transcription disabled, set `NVAGENT_LAB_DEEPGRAM_KEY` in
the test controller environment and pass `--speech-backend deepgram` to the
runner. That key is used only for the synthetic caller audio and transcription.
Select `--transport live` on a preview instance. The SIP comparison requires
an isolated instance with `VOICE_AGENT_SIP_LAB_ENABLED=true`, a configured
OpenAI signing secret, and a reachable webhook.

To exercise the temporary consultation rooms, enable chat on the isolated
instance and use the public CTI and XMPP routes. Run the eight scenarios with
the disposable colleague account created by the runner.

```bash
python3 tests/voice-agents-e2e/run.py functional --transport live \
  --case chat-busy --case chat-no-answer --case chat-dnd --case chat-decline \
  --case chat-relay --case chat-email --case chat-expired --case chat-hangup
```

The `chat-busy` case keeps the colleague on a second internal call until
the assistant asks them to finish it. The `chat-dnd` and `chat-busy` cases
check the caller audio and require a second acceptance after availability
changes. The `chat-no-answer` case leaves the chat silent and checks the
private phone fallback. Run `functional --transport live --case callback-attended`
to exercise a recent contact with direct dialling disabled and private
acceptance in chat.

On a SIP-enabled lab, also run `functional --transport realtime --case chat-dnd`.
Each case checks the invitation, delivery through automatic subscription,
removal event and empty colleague archive. The `chat-email` case checks for a
single hold announcement and a request for the caller to email the colleague.
The `chat-relay` case checks the colleague's callback promise and the mobile
gateway's contact, thread, plain reply and deletion of both messages. Separately
verify that installed clients show the room without a manual join, accept
plain text and drop the room at closure. Use two rooms with the same title to
confirm that replies stay in the selected conversation.

Run `python3 tests/voice-agents-e2e/run.py private-greeting --transport live`
to isolate the private GPT-Live opening. The probe originates the normal private
consultation leg to its temporary extension and starts the published consultation
assistant without waiting for a transfer decision from the public agent. It
compares a silent answer, a spoken greeting from the test phone, and a delayed
provider activation prompt. The parent modes keep a real public caller session
open and originate the consultation with that channel as its originator.
Use `--case silent` for the unattended baseline or `--calls-per-mode 3` to repeat.
The `parent-recovery` control records the production greeting timeout and keeps
that provider session open briefly to test whether an activation prompt wakes it.
The report records provider readiness, input and output timing, and the synthetic
phrase heard at the phone. The probe uses an isolated ARI application and skips
Activity persistence for the synthetic parent and child.

The `load` profile calls a disposable agent from one, two, three and four phones
concurrently. Each admitted caller records the configured welcome, requests a
spoken reply and stays connected through a 35-second observation window. The
report correlates each phone with its terminal Activity row and distinguishes
capacity fallback from media failures. The test reads the running GPT-Live limit
and leaves it at the administrator's setting. Run `run.py load --transport live`
for GPT-Live. On a SIP-enabled lab, `run.py load --transport realtime` also
exercises pure SIP and mixed calls. Select a workload with `--case calls-4` or
`--case mixed-4`. Record image IDs and host pressure when comparing runs.

The `reason-farewell` and `reason-split` cases synthesize the disposable
colleague's exact extension for each run. The farewell case needs NumPy on the
controller and Satellite's content-free playback observations at INFO. Enable
`SATELLITE_LOG_LEVEL=INFO` only for the test window and restore the previous
setting afterward. The runner rejects the old recorded question on the
caller leg, scores the configured voice's questions in separate windows,
and checks both Asterisk playback acknowledgements. A
successful prompt pair and a successful hangup are separate assertions.
The debug log records the first caller audio signal after a reason
request. On failure the runner preserves the pre-hangup SIP and tool state,
then rereads the synthetic transcript after disconnect so the final speaker's
words have time to reach storage. The report flags whether it observed runtime
cleanup. A missing transcript match alone cannot establish what the caller said.
The `quoted-farewell` control continues the conversation after a quoted
“arrivederci” and checks Activity for a hangup tool invocation.

Run `reason-farewell` on multiple independent calls. In each call,
confirm from the caller recording that both the initial question and the
reminder were audible. After a genuine farewell, require a spoken goodbye,
an agent-initiated hangup within 15 seconds and zero colleague invitations.
Use `reason-split` to confirm that the colleague hears the reason privately
when the caller gives it in a second utterance during recipient lookup. The caller should hear
no repeat request for that reason.

The load report uses the same INFO window to correlate
provider audio, the first frame accepted by the Asterisk writer, and what the
caller heard. These timestamps measure different points in the audio path.
Set `NVAGENT_REQUIRE_AUDIO_MARKERS=1` on the controller to require every
admitted GPT-Live caller to have those startup observations.

### Diagnose GPT-Live greeting latency

On the authorized lab, enable Satellite INFO for the test window and run
`python3 tests/voice-agents-e2e/run.py latency --transport live --compare-greetings`.
The comparison places four pairs in each caller mode, for 16 measured calls,
and alternates which greeting runs first across pairs within each mode.
`--calls-per-mode` sets the number of pairs per mode here. The configured
fixture greeting and the default greeting use the same test agent, model,
voice, language and call settings. Use separate report directories for each
candidate and restore the previous log level afterward.

The report pairs the first recognized word at the SIP phone with the run's
Satellite monotonic timestamps. The caller and Satellite clocks each have their
own origin. Compare intervals measured on the same clock. A comparison needs
both caller-side greetings and complete startup measurements for each pair.
Report missing or repeated greetings and fallbacks with the attempted count.
The A/B comparison informs diagnosis. The regular `latency` profile applies the
release gate to the configured greeting.

| What the timestamps show | Candidate to investigate |
| --- | --- |
| WebSocket connect takes most of startup | Break down DNS, TCP and TLS latency before choosing a connection change. |
| First signal precedes database acceptance or bridge start | Measure the wait after audio arrives, then test reducing or overlapping the operation that holds playback. Preserve admission and cleanup on failure. |
| Leading below-threshold audio remains queued when speech arrives | Test dropping only the queued leading silence and check that the first syllable survives. |
| Packets are spaced far apart, with little leading silence still queued | There is little queued audio to remove. Compare first-word time between greeting variants. |
| The configured variant is consistently slower within pairs | Test a simpler provider instruction with the configured greeting text held fixed. |

Satellite logs WebSocket connect begin and end, `session.start` send begin
and end, provider acknowledgement, database acceptance begin and end, bridge
start, first audio packet, first above-threshold PCM frame and writer
acceptance. Through the packet that contains the first signal, it also logs
the packet count, largest packet gap and duration of received below-threshold
audio. At that packet it records how much audio remains in the provider FIFO,
including how much of the leading quiet audio remains there. A frame already
held by the writer is outside that FIFO. These diagnostics contain numeric
timings and counts only. The caller-side word timings still determine the
greeting result.

## Preview follow-ups

Record the published FreePBX and Satellite image IDs, host CPU and memory,
running call cap, and passed/attempted count for each live result. For attended
tests also record the CTI and gateway images. Use synthetic callers with a
native fallback and measure speech at the receiving phone.

| Check | How to qualify the preview |
| --- | --- |
| GPT-Live welcome and capacity | Run `latency --transport live --calls-per-mode 2` first. Every caller must complete and hear one configured welcome. Once p95 is at most 3,000 ms, run the default 40-call profile. Run `load --transport live` at cap two and check replies, busy announcements and terminal Activity for each caller. Compare constrained and reference hosts to check whether sustained host pressure disrupts calls within the configured cap. |
| SIP Realtime lab qualification | Before opening SIP beyond the lab, compare pure SIP and mixed loads on constrained and reference hosts. Record caller-heard first audio, replies, RTP, codec, host pressure and Activity for the same calls. Report SIP latency separately. Check a valid signed webhook through the deployed proxy and measure caller silence and the Activity reason when invalid credentials trigger fallback. |
| Physical proxy handset | Verify an answered native control call before an attended call on the same handset. Check the negotiated codec, SRTP and two-way audio on both calls. |
| Recovery and headroom | After warm-up, sample Satellite RSS, threads and file descriptors at idle before and after each 29-call batch. Verify every call has a terminal Activity record. During overlap, check the native transcription result and both agent recordings. Check that an unrelated call remains usable while the ARI queue drains. |
| MariaDB writes | On a disposable database with user statistics enabled, compare `information_schema.USER_STATISTICS.TOTAL_CONNECTIONS` for `voice_agent_monitor` before and after a known batch. Sample from another account. Isolate event writes for a per-event measurement. During live load, this account also performs health and pending-call operations. Record queue depth and replay duration before deciding whether to reuse connections. |
| Legacy upgrade and restore | Record image download separately from action duration and time until services accept requests. After upgrade, call an existing published route before any manual reload and check that its first call reaches the agent and exchanges audio. After restore, check distinct assigned ports, saved routes and fallbacks, ability to use encrypted credentials, and the monitor/config account grants. |

Active calls can fall back or end during ARI loss. A continuity change needs a
tested ownership and recovery design. Removing legacy contracts, IVR grants or
upgrade cleanup requires an inventory of supported restored publications and
upgrade paths.
Separate transcription and agent processes, or per-call ARI dispatch, need
overlap evidence showing which stage disrupts an unrelated call.
Check that Activity distinguishes media interruptions from terminal failures
alongside the caller recording. If the historical provider sideband disconnect
recurs, capture the sanitized close code and exception type.
Revisit recent-contact lookup when the PBX has a trusted caller identity signal.
Verify both in-app help URLs after the bilingual administrator manual is
published. Both locales returned HTTP 200 on the deployed preview for
[documentation PR #88](https://github.com/NethServer/nethvoice-docs/pull/88).

Grok credential setup remains a separate preview decision. The proposed wizard
owns in-app test calls, recommended model and voice choices, comparisons and
voice preview. Duplication, prompt templates, cost reporting, export, version
rollback and additional admin roles remain product follow-ups.

Use the functional `attended-withheld` case to check both Asterisk caller
presentation fields, the identity shown to the receiving SIP phone, the
private greeting and the Activity caller number on an owned loopback carrier.
The `attended-no-message` case checks the caller hears that the colleague is
unavailable after the colleague says only “Pronto?” and disconnects. It checks
the reported email regression. `name`, `denied` and `attended-accept`
also check the caller recording for premature handoff claims.
Repeat the attended case with a colleague who declines. A progress update may
say the agent is contacting the colleague. Require any promise of a transfer
to follow the confirmed handoff, and verify that a decline leaves the caller
with the agent and no transfer committed.
