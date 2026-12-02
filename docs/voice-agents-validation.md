# Voice agents validation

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

Earlier standalone Satellite measurements are in the [alpha validation archive](../satellite/docs/voice-agents-validation.md).
