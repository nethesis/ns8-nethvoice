# Alpha validation

The cleanup starts from NethVoice `d1e23cae8f286af401397afa290cf5fe94d09d30`
and Satellite `327b714ed977970afe1ac97fd9a5fc9af839c94a`, including the
separately preserved callback and compact-channel-ID fixes. Recovery bundles,
tracked patches, untracked files and previous development notes are retained
outside published documentation.

The rewritten branches incorporate current main: NethVoice
`1da25a1554b5a0c0ab350c7cd01079f9f3fb07d7`, Satellite
`1599a81f9ea96f4aea47d2121252267c10976f5f`. Current executable runtime code
is introduced by Satellite's call-execution commit; the paired NethVoice runtime
pin identifies the published base image; CI tests its matching source revision.
Python remains 3.12.13.

| Gate | Evidence |
| --- | --- |
| Fresh baseline, unsupported development DB rejection, interrupted retry | Disposable MariaDB; old objects unchanged on rejection; seed and repeated setup verified |
| Paired PHP/Python, provider emulators, ARI, routing and recovery | 266 runtime tests passed, including real disposable DB integration |
| Server authorization, CSRF, immutable publications, grants and restore | PHP/MariaDB harness passed, including separate runtime accounts |
| Native CDR/CEL identifier bounds | Strict native field limits reject UUID-sized channel IDs; compact Local identities and independent session/run correlation persist |
| UI type/lint/format/unit/build/browser | Passed; seven unit tests and 27 browser cases |
| Transcription | 137 Python tests passed, one skipped; nine PHP segmentation regressions passed |
| NS8 unit regressions | 89 passed, including 14 subtests |
| EN/IT administrator manual | Docusaurus built both locales; existing browser-data-age warnings remain |

Staging validation uses a disposable instance. A protected backup includes databases,
secret/environment files, native PBX state, service overrides and exact images.
The pre-reset databases were restored on an isolated MariaDB server before reset;
old image identities are pinned for rollback. This rehearses the database portion,
not a full NS8 machine recovery. Native CDR and unrelated PBX tables matched their
pre-reset fingerprints after installation and supported configuration recreation.

A fresh Receptionist was disabled/unpublished before its test configuration was
saved and published. Runtime readiness requires authentication, reports v8 with
four tools and no monitoring degradation. Both services run independently of
transcription enablement. Installation repetition preserves the current publication.

## Controlled staging observations

- GPT-Live primary WebSocket: caller-side audio was observed; a synthetic goodbye
  invoked the enabled hangup tool and ended as `ended_by_agent`, leaving no channels.
  First caller-side signal energy was about 3.58 seconds in that trial. This is not
  a human listening or intelligibility measurement.
- OpenAI Realtime SIP: an approved extension transfer recorded both native handoff
  and `transferred`, then left zero channels. The test target was a controlled,
  unregistered native extension with safe native hold fallback, not an employee
  answering a telephone.
- A denied destination was not reached. An independent registry check using the
  real restricted DB account returned one approved directory target and one
  callback candidate, rejected the other extension and performed no ARI action.
- Killing only the runner during one owned call exercised supervisor/recovery.
  The run became `interrupted / runtime_restarted`, with zero remaining channels.
- A deadline trial exposed the native watchdog firing before the runtime because
  its seconds were rounded down. The failing regression and fix keep the runtime
  deadline authoritative and add bounded native-watchdog grace. The corrected
  live trial recorded `fallback / duration_exceeded` and left zero channels.
- Actual native CDR/daily CDR/CEL probes retained compact provider/consult Local
  identities, both CEL halves and independent session correlation under strict
  SQL limits, without provider connections or container replacement.

GPT-Live spoken-name transfer and both GPT-Live/Realtime callback trials did
not establish a confirmed handoff. The controlled provider windows closed after
ten attempts; synthetic CDR and test-extension fixtures were removed. Defaults
were restored, services remained healthy and zero channels remained. Do not count
their ordinary completion as transfer success. Human listening, subjective barge-in, long-duration calls, actual employee-answer
confirmation, Grok live coverage and coexistence under sustained transcription
load remain separate acceptance gates. Never infer these from provider
acceptance, media events or signal-energy measurements.

## Image and source provenance

The earlier source-build validation used Satellite source `6ad35f66af1071e088e3905aa92eb596e2068416`,
with archive SHA-256
`9f4566b8800285c494026a74618574d94aff3d911993b207be0a7c624de01fdf`.
Every tracked archive file matched the finalized source. The paired disposable
PHP/MariaDB/runtime harness passed all 266 runtime tests, including restore,
using that archive and the current PHP source. The same harness also passes
with only agent/test dependencies installed and exercises authentication, HTTP,
native dialplan and restricted grants using the full built FreePBX image.

Local full image identities (not published release tags):

| Image | SHA-256 image identity |
| --- | --- |
| Supervised Satellite | `9d57deef19c09a29d5b993023626d273a7d435cc462dc4b5fee68ccbada0e485` |
| FreePBX | `1342b388a6b2c760943d8be489b7984f5fc85c0e7431b0463c89b13399418240` |
| NS8 module | `ba6f79a20a46e786bc98dd3b698453c76ef43661069d8da2efe9318069b91b12` |

The Satellite image matches runtime and transcription source, runs Python
3.12.13 as UID/GID 65532 and excludes diagnostics. The standalone runner image
was also built. The NS8 image's lifecycle files match the source and request 44
TCP ports. FreePBX image checks verified 58 source/asset files, v8-only contracts,
compiled UI assets without source maps or dependency directories, absent reset
helpers and native dialplan regressions using its installed FreePBX library.

The provider observations above used source-verified feature overlays on saved
installed image identities, including the watchdog fix. They do not establish
provider acceptance for every later image rebuild. Deployment-specific image
references, backups and recovery receipts remain in protected verification
material outside published documentation. Local Docker builds omit optional
BuildKit cache mounts where the host has no BuildKit plugin; production build
recipes are unchanged. The module build context excludes private test artifacts.

## CleverAI local integration — 2026-10-26

Starting revisions: NethVoice `c2729414d6ca2c5e264416b33ee66b22b8a544e3`,
Satellite `6ad35f66af1071e088e3905aa92eb596e2068416`, both on `voice_agents`.
The existing PRs were open and their remote heads matched these revisions.
Pre-existing NethVoice changes were saved as a patch before editing and preserved,
including the shared `retrieveHelper.sh` reload request and deletion of the old
agent-specific checker. No commits, pushes, builds, deployment or provider calls
were performed. Satellite runtime code, publication schemas and runtime pin were
not changed.

Automated checks passed:

- Disposable MariaDB/PHP foundation harness, including fresh-install rejection,
  interrupted setup, repeated setup, immutable snapshots, restore and least-privilege
  accounts. The CleverAI service regression also covers credential omission without
  an encryption key or environment discovery, both directions of trunk compatibility,
  forbidden local settings, Save activation/reload failure/retry, native readiness,
  VisualPlan fallback/cycles, stable identities, revisions and in-use deletion guards.
- Native dialplan generation using FreePBX extension classes from the existing alpha
  image: four inherited SIP headers, PBX caller/DID sources, empty-DID fallback,
  managed-trunk Dial with the existing 20-second connection timeout, failure fallback,
  ANSWER/CANCEL termination guard, unconnected fallback and absence of Stasis/agent
  events. Fallback uses a pinned resolved native destination across reloads.
- 266 Satellite foundation tests, paired runner contract and native CDR/CEL checks.
  CleverAI has no runtime publication or binding visibility and creates no synthetic
  run. Existing local OpenAI/Grok runtime behavior remains covered.
- UI type checking, lint, formatting and seven unit tests; nine focused browser
  cases covering CleverAI trunk/create/edit/delete, local publishing and EN/IT
  monitoring. Four NS8 agent-review tests and all nine native transcription
  regressions passed.

The optional full Wizard HTTP authentication harness was skipped because
`M0_REST_AUTOLOAD` was not selected; existing access-envelope/CSRF checks passed.
The initial system-Python run lacked runtime dependencies; the successful harness
used the existing Python 3.12 test environment. Existing dependency deprecation
warnings remain. No new dependencies were added.

**External acceptance still required:** no real CleverAI call, wire-level SIP/audio
check, human audio acceptance or external webhook provisioning was performed.
The full experimental dialplan was not available locally. `agent:<agent_id>` is
only the proposed stable `X-OS-Extension` identity; CleverAI's required registration
or accepted value, and its handling of empty caller headers, remain unconfirmed.
The generated failure/hangup paths are checked automatically, not proven against
CleverAI/Asterisk live calls. Transfers back to NethVoice remain deferred.

Changes are confined to the PHP service/native projection/dialplan, Agents UI and
translations, the runtime binding view's external-execution filter, focused tests
and maintained guides/validation notes. There are no table or publication-contract
migrations and no development database conversion or erasure. To revert this local
work, remove only the CleverAI additions while retaining the separately preserved
pre-existing changes; do not reset the working trees wholesale. Local logs and the
pre-existing patch are under `/tmp/cleverai-*` and are not release artifacts.


## Published Satellite base — 2026-10-26

NethVoice now consumes `ghcr.io/nethesis/satellite:pr-56`, verified in GHCR and
pinned to `sha256:e7b765730884612500658824857c02b4ff7f2191d40768b40ebbd81fb1d7479b`.
The image's source label is `407c73f266ab528267e28251beefdc1fc41e44ac`, the PR merge
revision; its Git tree matches head `6ad35f66af1071e088e3905aa92eb596e2068416`.
NethVoice CI checks out the exact image source revision for paired tests.

Both entrypoints imported successfully in the downloaded image under Python
3.12.13. Build-script smoke checks passed for the pinned default, local override,
launcher/user setup and import-failure rejection. Shell syntax, CI YAML and diff
checks passed. No full image build, hosted CI, deployment or provider calls ran.
The source-archive results above remain historical evidence.

**Merge gate:** replace the development PR image with a versioned Satellite
release; update its digest and the matching CI source revision together.


## Shared Python lifecycle — 2026-10-26

The refactor starts from NethVoice `c2729414d6ca2c5e264416b33ee66b22b8a544e3`
and Satellite `6ad35f66af1071e088e3905aa92eb596e2068416`, both on `voice_agents`.
Both PRs were open with matching remote heads. Existing uncommitted work,
including the preceding action/build cleanup and CleverAI changes, was preserved.

`main.py` now owns the application lifecycle and both private HTTP servers on one
event loop. `transcription.py` owns optional pipeline startup/retry/cleanup;
`voice_agent/` retains call handling and its separate ARI application. Both current
transcription flags, endpoint paths, authentication, credentials, schema and stored
volumes remain in place. No persistent data was converted or removed. The obsolete
NethVoice subprocess launcher and its supervisor-specific tests were removed.
Normal MQTT/ARI failures recover within transcription. Shutdown cancels connector
starts and connection tasks, closes transcription-owned media/RTP resources, drains
HTTP requests and kills/reaps expired enrichment/ffmpeg workers. PostgreSQL connection
attempts are bounded and startup schema work runs off the shared event loop.

Python 3.12 validation:

- Satellite runtime foundation: **261 passed, 5 skipped** (database-backed cases
  require the disposable integration harness).
- Satellite transcription/application: **156 passed, 1 skipped** (real Deepgram round-trip
  requires provider credentials); existing aiohttp BasicAuth deprecation warnings remain.
- Connector cleanup checks after adding concurrent-close coverage: **7 passed**.
- NethVoice packaging and lifecycle checks: **28 passed**.
- Actual SIGTERM/SIGINT shutdown and HTTP auth/path isolation passed for all four
  transcription-flag combinations. A synthetic active agent call/runtime survived
  transcription startup failure and recovery. Real disposable worker processes
  were reaped on timeout, request cancellation and API shutdown.
- Current source started/stopped in both modes as UID 65532 using the existing
  published image's dependencies, with a read-only test source mount and no network.
  This validates dependency compatibility; it is not a rebuilt/published image.
- Shell syntax and both repository diff checks passed.

The pinned PR #56 image predates the shared lifecycle. NethVoice deliberately
rejects it at the import check. **Publish the updated Satellite image, refresh the
image digest and CI source revision together, and replace the PR image with a
versioned release before merge.** A local updated image can use `SATELLITE_IMAGE`.

No commits, pushes, full image builds, deployment, real PBX/provider calls or
human audio acceptance were performed. A fatal process failure now affects both
components and is recovered by systemd; ordinary connection errors stay local.
The earlier subprocess-supervisor and image observations above are historical.


## Authorized commit/push verification — 2026-10-26

The user subsequently authorized committing and pushing the local changes.
Satellite was pushed at `f39996479009a8e9a0ff05d05ea6d0379f9d03f3`; its
[PR image workflow](https://github.com/nethesis/satellite/actions/runs/40342741463)
passed and published the shared lifecycle. The verified image is
`ghcr.io/nethesis/satellite:pr-56@sha256:3e8df2c59bdb2b9ec58fac850fafc430721490a890d10c78dd595f455ad1a36a`.
Its label pins source `66253bf9345b4be369a24b07692b522a3c02998f`; that PR merge tree
matches the committed Satellite tree. NethVoice now pins this digest and checks
out the same source revision for cross-repository tests, resolving the earlier
old-image packaging limitation. A versioned release remains required before merge.

Pre-push validation passed: 418 Satellite tests (six credential/database cases
skipped); the full disposable PHP/MariaDB harness including 266 runtime tests,
HTTP authentication/CSRF, native dialplan and restore/least-privilege checks;
88 NS8 unit tests plus 14 subtests; nine PHP transcription regressions; UI type,
lint, formatting, seven unit tests, production build and all 29 browser tests.
The browser rerun used writable Chrome configuration and a short temporary path
to avoid host sandbox/socket-path launch failures. No product changes were needed.
No deployment or real provider/audio acceptance was performed.


## IVR routing removed — 2026-10-26

The product decision removes IVRs from agent routing and the roadmap. Starting
revisions are NethVoice `47cb49b1826dd80a4a16ffdd07b30de701353b25` and Satellite
`f39996479009a8e9a0ff05d05ea6d0379f9d03f3`, both on `voice_agents`.

Native inventory, REST searches, agent dialplan wrappers, runtime target reads,
menu traversal, routing authorization, model advertisements and UI metadata now
support extensions and queues only. Recent-caller callbacks remain independent.
A saved v8 IVR flag cannot authorize discovery or transfer. OpenAI Realtime's
strict advertisement projection accepts the known narrowed schema and continues
to reject unknown schemas; other providers retain the runtime's one-of constraint.

The immutable v8 schema/tool JSON files and existing publications are unchanged.
Retired wire fields are inert. Two empty read-only compatibility views keep the
currently pinned runtime's queries working during a matching-image upgrade;
they expose no IVR inventory or branch data. Native FreePBX IVR records and
administrator-selected VisualPlan fallback routes are preserved. Workspace
instructions and the local release plan explicitly exclude future IVR activation.

Validation passed: the disposable PHP/MariaDB/auth/native-dialplan/restore harness
including **265 runtime tests**; **36 focused routing/greeting tests** and **18
provider/callback tests**; UI type/lint/format checks, **seven UI unit tests**, the
production build and browser regressions. Repeated installation preserves native
IVR data, drafts, credentials, immutable publications and the canonical catalog.
No commit, push, deployment or real provider calls were performed for this removal.


The user subsequently authorized commit/push of the IVR removal. Satellite commit
`03eb3dcf84eface5cc8eee3a24ca6cf026bb70dc` passed its
[PR image workflow](https://github.com/nethesis/satellite/actions/runs/40350779523).
NethVoice now pins `ghcr.io/nethesis/satellite:pr-56@sha256:ef50b10b07135e0a730587b1f7ab9779113b0f6536d793f591fbe08425bb73e4`
and source `52b178eb28ffecc81f8dc5d4d724bb8730020097` for paired CI tests.
The published merge tree matches the committed Satellite tree. A versioned
Satellite release remains required before merging; no deployment was performed.

## Voice agents preview qualification (2026-12-02)

The lab results below record what still affects preview qualification and which
checks remain open. See [Preview follow-ups](voice-agents-testing.md#preview-follow-ups)
for the procedures and acceptance criteria.

### GPT-Live welcome and capacity

On the four-vCPU reference lab, all four short-sample calls on build
`pr-1071.2279-1.10e3323` (`02d97d15`) completed and heard one configured
welcome. Median first audible welcome was 3,358.5 ms and p95 was 4,036 ms.
The short sample exceeded the 3,000 ms gate, so the 40-call qualification
remains pending. [Build 2279 publication](https://github.com/nethesis/ns8-nethvoice/actions/runs/46849994763)

In the 16-call greeting comparison on the image published from `b0e07f5a`,
the caller recording verified one welcome in six of eight configured calls
and eight of eight default calls. All 16 completed and six pairs qualified.
Configured minus default first-word time had a median of −428 ms in VAD
mode and +34 ms in continuous mode. The default greeting gave no consistent
speedup. The time from first provider audio packet to detectable speech was
1,099–2,900 ms, with 0–80 ms of leading quiet audio still queued at the
first signal. The bridge was already ready in all 16 calls. These timings
point to provider audio startup as the largest observed delay.
[Greeting comparison build](https://github.com/nethesis/ns8-nethvoice/actions/runs/46871837456)

On build 2279, a four-caller wave at the default cap admitted two callers.
Both heard the welcome, received the requested reply and completed. Both
overflow callers heard the busy prompt, reached native fallback and recorded
`capacity_exceeded`. A separate zero-cap call also reached native fallback
and exchanged audio markers in both directions. The four-vCPU host had at
least 965 MiB of available RAM during the load sample.

On the reviewer lab with 4 vCPU and 7.5 GB RAM, build
`pr-1071.2274-1.0556ea2` handled two waves of four callers at a temporary
cap of four. All eight heard a welcome and relevant reply. A branch image
with `08628463` again enforced cap two across waves of one to four callers
without `media_backpressure`. Its first call after the module update fell
back with `media_prepare_failed` after Asterisk returned HTTP 422 when adding
the channel to the bridge. Two calls immediately after a Satellite restart
and the later load waves completed.

In the earlier one-vCPU, 1.7 GB shared-host tests on `fb662323`, all four
callers in a four-call wave hit `media_backpressure`. Five of eleven
single-call trials also failed, with sustained swapping and up to 42% CPU
steal. These results leave host-pressure behavior open even with admission
limits working on the reference host.

### Attended transfer and SIP

On build 2279, the direct and attended calls established a native bridge
with two-way audio. The denied caller heard the substantive refusal
4,464 ms after the request finished playing. The trace showed no transfer
commit. Both split-turn calls delivered the reason privately without asking
again. On the reviewer branch image with `08628463`, one acceptance
transferred the call and two declines left the caller with the agent.
The agent still promised a transfer before the consultation result,
including on a call that was never transferred.

Two of three genuine farewells on build 2279 ended within 15 seconds.
The third caller heard a goodbye and stayed connected through the deadline
without a hangup tool invocation. Asterisk acknowledged both reason prompts
in all three calls. Caller recordings confirmed both prompts in one call.
The quoted-farewell control continued the conversation.

The maintainer closed the SIP lab round on December 2 with SIP Realtime
still behind the lab switch. On build 2274, a wrong webhook secret led to
10 seconds of caller silence before ringing the native fallback and recorded
`provider_webhook_signature_rejected`. A known-invalid dedicated API key
was rejected on save. SIP latency, credential-fallback silence and signed
delivery through the deployed proxy remain checks for SIP lab qualification.
The reference lab had no eligible physical proxy/SRTP contact for an
answered native and attended comparison.

### Upgrade, restore and recovery

With images staged and no active calls, build 2279 upgraded the reference
lab in 226 seconds. All 17 containers ran with zero restarts. The upgrade
preserved 19 routes and 202 published versions, and all four chat listeners
and the public XMPP WebSocket passed. All seven Agents and MediaMTX ports
were distinct, six outside the retained legacy 39-port range. At idle,
changing and restoring the call cap each took about two seconds in
Integrations. Background apply took 16–20 seconds and readiness passed.
Time an image pull and a full disposable NS8 restore separately.

A December 1 live clone on `pr-1071.2266-1.0efae43` preserved the agent
encryption key, regenerated service credentials and ports, and started with
Agents off. It exposed a Satellite restart loop from copied units. The
clone action now drops those units from the copied target lists
(`334c9acd`, covered by an action test). Enabling Agents on the test clone
recreated the runtime accounts and the UI responded successfully.
The paired foundation suite exercised database restore and grants on
MariaDB 11.8.9, with 537 Satellite tests on `04a9b86c`. Full NS8 restore
timing and validation remain open.

After warm-up on build 2279, all 29 sequential calls received detectable
speech and reached completed Activity. Idle RSS fell from 157,952 to
147,772 KiB, threads rose from 11 to 15 and file descriptors stayed at 12.
Satellite transcribed the test phrase from a concurrent native call while
both GPT-Live callers heard their greetings and replies and completed. The
transcription RTP wait fix in `50e68af1` ships to 1.8.x installations with
this PR by maintainer decision. Process isolation still depends on evidence
from overlap tests.

A loopback test drained a saturated ARI event queue without disconnecting.
The slow-provider test on build 2279 exchanged media in both directions
after more than two seconds of startup delay. Separately, a disposable
MariaDB 11.8.9 run persisted 100 synthetic monitoring events in 1.24 seconds
and counted 100 monitoring connections. Live database samples counted
module-wide connections. Per-account churn during live mixed load and
call continuity during a deployed ARI backlog still need measurement.
