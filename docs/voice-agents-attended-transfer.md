# Attended transfer

This feature adds an opt-in consultation before transferring a caller to a person.
Queues retain direct transfer. Existing v8 publications and tools-v5 remain
unchanged; new settings use publication v9 and transfer tool v3 in tools-v6.
Deploy matching NethVoice, Satellite, CTI server and chat gateway images before
enabling it. Build the bundled Satellite image from the same NethVoice revision
as FreePBX. Live acceptance gaps are listed below.

## Enable it for Receptionist

1. For chat consultations, enable NethVoice chat and verify the gateway is running.
   In **Agents**, open the built-in **Consultation assistant**. The first preview enable creates this internal draft. Select its own
   provider trunk, voice model, language, voice and instructions. For chat, enter
   a text model supported by that provider, or use a GPT-Live backend model.
   Save, publish and enable this assistant. It has no public VisualPlan destination,
   public fallback route or general PBX tools.
2. Open **Receptionist** and select **Attended transfer** under **Transfer to
   people**. Authorize phone consultation, chat consultation, or both, and select
   the published internal assistant.
3. Keep the intended people in Receptionist's existing transfer grants. These
   settings add no destinations. Save and publish Receptionist. New calls pin
   both published agents; ongoing calls retain their existing versions.
4. Test with consenting colleagues on the staging instance. To return to direct
   transfers, explicitly select **Direct transfer**, save and publish.

The default assistant starts disabled and unpublished until its provider and
voice are configured. Repeated setup preserves administrator edits and existing
custom assistants. Internal assistants cannot be converted
into public agents or deleted while a published public agent references them.
Existing agents stay direct until an administrator publishes these settings.

## Call behavior

The Receptionist obtains a concise reason and looks up the requested colleague.
Only a main extension uniquely belonging to one CTI person qualifies. The caller
can correct their request while Satellite verifies the destination.
GPT-Live asks for a missing reason in the current Receptionist voice. If the
caller stays silent, Satellite waits eight seconds after Asterisk confirms
playback and then requests one reminder in the same voice.

The Receptionist asks the caller to wait once while checking availability.
On GPT-Live, Satellite checks for a wait phrase in the assistant's output
since the caller last spoke and checks playback at the media bridge. When
both checks pass, Satellite skips the extra announcement. This check uses
no caller transcript and stores no recording.

Once Satellite reserves the verified colleague, speech, noise and delayed
audio events cannot cancel the request or change its recipient. Hanging up
still ends the consultation. While the caller is on hold, Asterisk disconnects
their audio from the Receptionist. A separate provider session talks privately
to the colleague.

With both channels enabled, send the private chat invitation first. If the
recipient is online and idle and sends no reply within 20 seconds, close the
chat and ring for up to 20 seconds after checking availability again. Any
reply keeps the consultation in chat. If the recipient cannot ring at either
check, keep using chat. Without chat permission, try the phone directly if
available. Also try the phone if chat capacity is exhausted, the opening
times out or the gateway confirms the invitation was never sent. An uncertain
delivery stops the attempt. Never reopen chat after a phone attempt. An explicit decline is terminal. DND permits chat
but forbids a new ring; a chat acceptance asks the colleague to become available
and accept again within the original deadline. Forwarding and voicemail routes
are excluded: the generated route dials only the person's native PJSIP devices,
checks DND/forwarding and ignores endpoint redirect requests.

The colleague may accept, decline, return a message or ask one question. The
Receptionist temporarily resumes the caller conversation for that question and
returns one bounded answer. A final decision may supersede the question. Hold
music continues without periodic spoken updates until a question or outcome
is ready. The consultation starts with 60 seconds. Switching from chat to a
private phone consultation starts a fresh 60 seconds for ringing, conversation
and clarification together. Neither deadline can exceed the caller's session.

A phone answer or voicemail greeting is not acceptance. Backend actions require
colleague input before a phone decision; the configured model interprets the
colleague's explicit intent. Phone acceptance reuses the answered leg. Chat
acceptance rings only after a fresh eligibility check. A result never silently
becomes blind transfer. Failed consultations resume the working Receptionist.
The same person cannot be retried automatically within the caller session.
If preparing an invitation times out before a phone or chat delivery attempt,
the caller can explicitly request one more attempt on a new turn. Satellite
uses the original reason and verifies the colleague and permissions again.
Only the pending retry offer can authorize this attempt. A timeout after sending began
does not qualify because the colleague may have received the invitation.

## Private services and chat

FreePBX serves the recipient API through its existing Apache process on a
separate authenticated loopback listener. `libExtensions.php` resolves exact,
unambiguous main extensions and reads live Asterisk hints and forwarding flags;
`libCTI.php` resolves native users and their current profile permissions. Chat
requires both NethVoice CTI access and the profile's chat permission. No CTI
server change, staff session or administrator token is required. The response
contains only recipient identity, main extension, effective presence, device
state, chat permission and observation time. Missing or ambiguous identities,
failed native reads and stale observations fail closed.

The chat gateway has a separate authenticated loopback HTTP interface; it shares
no routes with the public gateway. Satellite receives scoped recipient/chat keys,
never a staff JWT, administrator token or broad XMPP component secret. Provisioning
stores keys in protected module state and includes them in normal backup/restore.
No reverse-proxy route exposes either private listener.

At the chat stage the colleague receives an invitation to a private group such
as **Chiamata in attesa**. The only other member is the reserved service account
`voice-agent-assistant`. Both accounts are subscribed automatically. Human login
as the assistant, guest access, further invitations and public discovery are
disabled. Each consultation has a distinct room address, even on mobile where
two conversations may show the same title.

Satellite prepares Italian and English invitations locally using the configured
greeting, available caller name and reason. Other languages use the configured
chat model for the opening. Satellite handles standalone **Accetta**, **Accetto**,
**Accept** and **I accept** directly. Other replies go to the chat model.

Reply in the room with ordinary text such as **Accetto**, **Rifiuto** or
**Digli che lo richiamo tra dieci minuti**. The Receptionist addresses the
caller directly. For example, when Marco writes **Digli di mandarmi
un’email**, the caller should hear **Marco le chiede di mandargli un’email**.
The gateway checks the authenticated sender, room, current permission and
server timestamp. It ignores quoted text,
attachments, duplicates and direct messages. Satellite watches the main
extension's DND device through ARI for changes between polls and rechecks the
colleague's permission before acting on a decision and again before connecting
a call accepted in chat. If the colleague accepts while on another call,
the assistant asks them to finish that call. In DND it asks them to turn off
DND themselves. In both cases it waits for availability, asks again and
requires a fresh answer.
The original deadline still applies. Push suppression uses native presence
without a human login.

Deploy Satellite and the gateway with the matching ejabberd configuration
and CTI server. The CTI server updates the numeric extension's `Custom:DND`
device for both individual extension and user presence changes.

A final decision, hangup, failure or timeout closes the consultation. The gateway
destroys the room, notifies clients and purges the room and subscriber archives.
The gateway keeps a short cleanup journal without message bodies and retries
incomplete removal after a restart. Satellite cannot replay a decision from a
previous run. Previously delivered notifications and local device copies may
persist. Agents Activity follows its existing retention policy.

## Native handoff and cleanup

Both exact channels receive reciprocal unique IDs and an attempt token. After
private media cleanup and a final grant check, the answered Local `;1` channel and
caller enter bounded native contexts. `Bridge()` targets the complete channel
name: a Local uniqueid alone can also match its `;2` peer. Success requires both
exact channels in the same native basic bridge and both correlated `StasisEnd`
events. An ARI acknowledgement or dialplan entry alone is insufficient.

Native contexts clear the agent absolute timeout. Successful transfer releases
human legs from Satellite cleanup. A correlated native failure returns the caller
to the Receptionist; uncertain release records an uncertain outcome and leaves
native ownership intact, without a competing fallback or second transfer.
Restart reconciliation only removes consultation channels with persisted session
ownership and matching role/attempt markers still in this application's Stasis.
It never resumes an attempt or touches a native human bridge.

One consultation is permitted per caller and per recipient. Private voice and
text sessions count against runtime capacity and link to the caller's monitoring
run. Monitoring records bounded states, outcomes and errors under existing
retention/debug rules; transcripts remain disabled by default.

## Validation evidence and remaining gates

`freepbx/tests/agents/attended-handoff-probe.py` is an opt-in synthetic Local-channel
proof for an explicitly authorized NS8 staging node:

```sh
python3 attended-handoff-probe.py --authorized-test \
  --expected-host test-node --module nethvoice_test
```

On 2026-10-27 it passed on Asterisk 22.10.0 with the production reciprocal-token
checks and 10-second native waiting context: both answered channels entered one
basic bridge, both left Stasis, and the bridge survived controller disconnect for
11 seconds, beyond the original absolute timeout. Attempt tokens and the shared caller/colleague linked ID survived.
Cleanup removed only owned temporary channels/contexts and left zero calls, zero
provider connections, zero extension calls and unchanged containers/restart counts.
No FreePBX reload, service restart, human recording or transcript was collected.
Synthetic CDR/CEL history remains. No persistent probe rollback is pending.

Automated coverage includes PHP/Python publication parity, immutable v8 assets,
internal admission rejection, permission/concurrency/deadline limits, decline,
chat-to-phone fallback, DND chat acceptance, one clarification, exact native bridge
confirmation, uncertain-release safety, owned restart recovery, gateway room and sender
isolation, expiry and restart checks, repeatable setup and existing transcription
regressions. Browser checks exercise EN/IT opt-in settings and unchanged direct
agents. See [testing](voice-agents-testing.md) for commands.

The primitive proof does not replace end-to-end acceptance of the new image pair.
Before enabling on a live PBX, record image digests and source revisions, prove
service reads with no human login, real browser/mobile chat replies, all supported
provider paths, actual Satellite-stop survival, linked-ID/CDR/recording continuity
and transcription disabled plus each supported mode. Human listening must confirm
pronunciation, hold quality, private audio isolation, reason accuracy, clarification,
message relay and final audio. These results must not be inferred from unit tests.

## Image validation record (2026-10-27)

The published Satellite PR image is pinned to
`sha256:8a60dc2fdf2b8029f5101aa22fa11b166da7d1e0d69c4b552c9d72fb6e409f65`.
Its verified source label is PR merge revision
`14fac4d00c76cfa67fb2e839aa507c640ac6611d`; its tree equals feature head
`cc3c27c755b80c9cb45ba2866b9161530448d29d`. Paired CI checks out that exact
image source. Satellite CI passed 490 tests, with six documented environment/
database skips. NethVoice's final local paired validation passed 338 runtime/database tests,
92 module tests plus 18 subtests, seven UI unit tests and 32 browser tests; final
paired validation also covers the added recovery and chat-opening cases.

The recipient API now uses the standard CTI image without an upstream patch.
Native-schema tests cover permission revocation, deleted/ambiguous main-extension
owners, live presence and private request guards. The image smoke test verifies
Apache bearer-header forwarding, denial without native services and real
Asterisk manager reads of DND, forwarding and hint state. The two runtime clients retain
their existing scoped HTTP contract. Go tests, vet and the consultation race test
pass.
The module advertises 45 TCP ports. The built PHP and Python runtimes accept the
same synthetic v9 publication. FreePBX's isolated runtime checks confirm PHP,
G.729 and MP3 support. Existing native transcription tests pass 9/9.

These artifacts have not been deployed by this implementation run. The authorized
staging checks changed only temporary probe resources, left zero active calls
and preserved service start/restart state. Chat was disabled on the staging
instance at inspection. Updating the module/services and enabling chat requires
a separately approved maintenance window; existing Receptionist publication
remains unchanged. Live provider, browser/mobile chat, recording/transcription
continuity, actual Satellite-stop and human listening acceptance remain pending.

### Announcement and monitoring repair

Satellite continues the pending Live tool response before the announcement and
observes speech and subsequent quiet at the paced PBX media writer. It starts
native Asterisk hold music before attempting the verified recipient's phone.
Native idle hint state `0` is required alongside available effective presence.
An acknowledgement or audio activity alone does not verify announcement wording;
the listening checks above remain required.

Satellite mutes audio going to the provider before returning the consultation
tool result and restores it once Asterisk has detached the caller. The Receptionist
can hear the caller again when returning for a clarification or to report the outcome.

Fresh installation and repeated setup extend the consultation event enum without
rewriting historical events or publications. Bounded failure-stage codes use the
existing event `error_code` field. Native fallback explicitly stops hold music,
including when an ARI stop request fails. A failed caller recovery takes that
fallback immediately instead of waiting for the full call deadline.

The private opening now addresses the colleague and immediately identifies the
waiting caller and concise reason using the available PBX context. GPT-Live gets
this data in its speaking-model startup history, rather than only its delegated
backend. Generic configured welcomes do not replace the consultation opening.

A caller can ask to return a missed call without naming the colleague.
After the caller confirms a contact, the assistant uses the recent contact
reference. Returning the missed call supplies the reason for consultation.

Recent contacts include people reached when the external caller called in, as
well as people who called them. Answered incoming history must identify the
actual native recipient and a positive connected duration. Exact native attended
handoffs also qualify; an unanswered call, voicemail or private consultation alone
does not. The existing lookback, exclusions, confirmation and call-bound transfer
references remain authoritative.

Private refusal messages are relayed with attribution even when the colleague
chooses decline. The handset ends automatically on the final decision, before
provider accounting can delay it. The assistant opens with a short greeting,
caller name and reason; there is no separate self-introduction.

For an offline/DND colleague with voicemail enabled, Receptionist offers to leave
a voicemail and waits for explicit caller agreement. A short-lived offer permits
only that call's selected recipient, retaining the published transfer permission
or valid recent-contact reference. Native identity and mailbox configuration are
read through `libCTI.php` / `libExtensions.php`. The recipient endpoint uses
Asterisk mailbox existence, without loading mailbox passwords or addresses. A dedicated native wrapper rechecks mailbox existence using Asterisk's
[`VM_INFO(...,exists)`](https://docs.asterisk.org/Certified-Asterisk_22.8_Documentation/API_Documentation/Dialplan_Functions/VM_INFO/)
and the native unavailable-message route before acknowledging transfer. It stops
hold music and enters voicemail without dialing the handset. A mailbox removed
during handoff returns to the bounded native failure path.
