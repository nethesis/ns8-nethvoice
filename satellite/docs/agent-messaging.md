# Persistent agent messaging

Enable persistent chat in **Agent messaging** on a published voice agent. The
agent appears under **Voice agents** in the CTI Conversations page. Persistent
consultations use the selected internal assistant's chat identity when that
assistant has persistent chat enabled and the caller's agent uses chat
consultation. Existing published configurations retain their transport until
these settings are enabled.

Enable internal messaging on the agent that handles the original request.
Grant **Agent messaging** in the CTI profile of each internal user allowed to
send or relay messages. The chat channel additionally requires the existing
**Chat** permission. Users can reply to a specific message using the chat
client's reply action. An explicit `@username message` can address an internal
user. If several conversations match, the agent asks which message the user
means. A closed voice consultation never grants consent to transfer.

Synthesized voicemail and callbacks use the module's configured Deepgram
credential. Callbacks run during the configured weekday window in the module's
time zone. They dial the main internal PJSIP endpoint directly and require the
recipient to authenticate using a configured personal voicemail PIN before
playing any message. Traditional voicemail remains available through the
caller's explicit request during an attended transfer.

**Monitoring → Message delivery** shows attempts and verified outcomes without
displaying message text. Retrying an uncertain outcome schedules a readback
from the original channel so an uncertain send does not cause a second
delivery. A caller who cannot be identified as an authorized internal user can
receive a reply only in their original phone session.

Message bodies are encrypted in MariaDB under the module's agent configuration
key. The retention job removes delivered bodies after 30 days. Pending,
uncertain and failed messages retain their encrypted bodies and attempt
history. The ejabberd archive and recipient voicemail use their own retention
policies. Deploy matching Satellite, FreePBX, ejabberd and CTI images before
enabling the new settings.
