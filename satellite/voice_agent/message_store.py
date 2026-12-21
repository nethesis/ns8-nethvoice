"""Transactional conversation history and delivery queue for Satellite."""
import hashlib
import json
import os
import uuid
from datetime import datetime, timedelta, timezone

from nacl.secret import SecretBox

from .storage import database

HORIZON = timedelta(hours=48)
LEASE = timedelta(seconds=210)
TERMINAL = ('delivered', 'failed')
FORWARDABLE = {'question', 'answer', 'relay'}
PREFIX = 'asteriskcdrdb.voice_agent_'
SESSIONS = PREFIX + 'message_sessions'
CONVERSATIONS = PREFIX + 'conversations'
MESSAGES = PREFIX + 'messages'
ATTEMPTS = PREFIX + 'message_attempts'
CURSORS = PREFIX + 'chat_cursors'
SETTINGS = 'asterisk.voice_agent_messaging_settings'


def utcnow():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def stable_id(namespace, value):
    return uuid.uuid5(uuid.UUID(hex=namespace), value).hex


def content_box():
    master = os.environ['SATELLITE_AGENT_CONFIG_KEY']
    if not master:
        raise ValueError('messaging_key_unavailable')
    return SecretBox(hashlib.sha256(b'voice-agent-messaging\0' + master.encode()).digest())


def valid_text(text):
    return (isinstance(text, str) and all((ord(ch) >= 32 and not 0xD800 <= ord(ch) <= 0xDFFF) or ch in '\n\t' for ch in text)
            and 1 <= len(text.strip().encode()) <= 2000)


class MessageStore:
    def __init__(self, clock=utcnow):
        self.clock = clock

    def settings(self, agent_id):
        with database('config') as db, db.cursor(dictionary=True) as q:
            q.execute(f'SELECT * FROM {SETTINGS} WHERE agent_id=%s', (agent_id,))
            return q.fetchone() or {}

    def chat_agents(self):
        with database('config') as db, db.cursor(dictionary=True) as q:
            q.execute(f"""SELECT s.* FROM {SETTINGS} s
                JOIN asterisk.voice_agent_published p ON p.agent_id=s.agent_id
                WHERE s.chat_enabled=1 AND s.chat_since IS NOT NULL ORDER BY s.agent_id""")
            return q.fetchall()

    def cursor(self, agent_id, since, position=None):
        with database('monitor') as db, db.cursor() as q:
            if position is not None:
                q.execute(f"""INSERT INTO {CURSORS} (agent_id,enabled_since,position) VALUES (%s,%s,%s)
                    ON DUPLICATE KEY UPDATE position=IF(VALUES(enabled_since)=enabled_since,
                       GREATEST(position,VALUES(position)),IF(VALUES(enabled_since)>enabled_since,VALUES(position),position)),
                    enabled_since=GREATEST(enabled_since,VALUES(enabled_since))""", (agent_id, since, position))
            q.execute(f'SELECT position FROM {CURSORS} WHERE agent_id=%s AND enabled_since=%s', (agent_id, since))
            row = q.fetchone()
            return row[0] if row else 0

    def open(self, identifier, agent, assistant, recipient, *, caller=None, origin='consultation'):
        now = self.clock()
        caller_session = stable_id(identifier, 'caller')
        recipient_session = stable_id(identifier, 'recipient') if origin != 'consultation' else None
        # An unidentified phone caller is bound only to the live session.
        caller_participant = str(caller['account_id']) if caller else 'guest:' + caller_session
        with database('monitor') as db, db.cursor() as q:
            sessions = [(caller_session, agent, caller_participant, 'phone' if origin == 'consultation' else 'chat', now)]
            if recipient_session:
                sessions.append((recipient_session, assistant, str(recipient['account_id']), 'chat', now))
            q.executemany(f"""INSERT INTO {SESSIONS} (id,agent_id,participant,channel,started_at)
                VALUES (%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE id=id""", sessions)
            q.execute(f"""INSERT INTO {CONVERSATIONS} (id,agent_id,assistant_id,origin,caller_session,recipient_session,
                caller_account,caller_extension,caller_username,recipient_account,recipient_extension,recipient_username,
                created_at,active_until,consultation_until) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                ON DUPLICATE KEY UPDATE id=id""",
                (identifier, agent, assistant, origin, caller_session, recipient_session,
                 caller['account_id'] if caller else None, caller['mainextension'] if caller else None,
                 caller['recipient_id'] if caller else None, recipient['account_id'], recipient['mainextension'],
                 recipient['recipient_id'], now, now + HORIZON,
                 now + timedelta(seconds=60) if origin == 'consultation' else None))

    def close(self, identifier):
        with database('monitor') as db, db.cursor() as q:
            q.execute(f"""UPDATE {CONVERSATIONS} c JOIN {SESSIONS} s
                ON s.id IN (c.caller_session,c.recipient_session)
                SET c.state='closed',s.ended_at=COALESCE(s.ended_at,%s) WHERE c.id=%s""",
                (self.clock(), identifier))

    def start_recipient_session(self, identifier, channel):
        with database('monitor') as db, db.cursor(dictionary=True) as q:
            q.execute(f'SELECT * FROM {CONVERSATIONS} WHERE id=%s FOR UPDATE', (identifier,))
            row = q.fetchone()
            if not row:
                raise ValueError('conversation_unavailable')
            now = self.clock()
            previous = row['recipient_session']
            if previous:
                q.execute(f'UPDATE {SESSIONS} SET ended_at=COALESCE(ended_at,%s) WHERE id=%s', (now, previous))
            session = uuid.uuid4().hex
            q.execute(f'INSERT INTO {SESSIONS} (id,agent_id,participant,channel,started_at) VALUES (%s,%s,%s,%s,%s)',
                      (session, row['assistant_id'], str(row['recipient_account']), channel, now))
            q.execute(f'UPDATE {CONVERSATIONS} SET recipient_session=%s WHERE id=%s', (session, identifier))

    def close_session(self, identifier, party):
        column = 'caller_session' if party == 'caller' else 'recipient_session'
        with database('monitor') as db, db.cursor() as q:
            q.execute(f"""UPDATE {SESSIONS} s JOIN {CONVERSATIONS} c ON s.id=c.{column}
                SET s.ended_at=COALESCE(s.ended_at,%s) WHERE c.id=%s""", (self.clock(), identifier))

    def close_consultation(self, identifier):
        with database('monitor') as db, db.cursor() as q:
            q.execute(f'UPDATE {CONVERSATIONS} SET consultation_until=NULL WHERE id=%s', (identifier,))

    def append(self, conversation, identifier, direction, kind, text, *, reply_to=None, transport_reply_to=None,
               observed=False, session=False, compose=False):
        if not valid_text(text):
            raise ValueError('invalid_message')
        if not observed and kind not in FORWARDABLE | {'chat_turn', 'delivery_notice', 'invitation', 'instructions'}:
            raise ValueError('message_not_forwardable')
        payload = content_box().encrypt(json.dumps([identifier, text.strip()], ensure_ascii=False).encode())
        now = self.clock()
        with database('monitor') as db, db.cursor(dictionary=True) as q:
            # Allocate directional order while holding the conversation row.
            q.execute(f'SELECT id FROM {CONVERSATIONS} WHERE id=%s FOR UPDATE', (conversation,))
            if q.fetchone() is None:
                raise ValueError('conversation_unavailable')
            q.execute(f'SELECT * FROM {MESSAGES} WHERE id=%s', (identifier,))
            previous = q.fetchone()
            if previous:
                if (previous['conversation_id'], previous['direction'], previous['kind'], previous['reply_to']) != (
                        conversation, direction, kind, reply_to):
                    raise ValueError('message_conflict')
                if previous['body'] is not None and self.text(previous) != text.strip():
                    raise ValueError('message_conflict')
                return previous['state']
            state, due = ('delivered', None) if observed else ('pending', now)
            if session:
                state, due = 'delivering', now + LEASE
            q.execute(f"""INSERT INTO {MESSAGES} (id,conversation_id,direction,kind,reply_to,transport_reply_to,body,state,created_at,
                next_at,expires_at,lease,channel,attempts,compose_attempts)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                (identifier, conversation, direction, kind, reply_to, transport_reply_to, bytes(payload), state, now, due, now + HORIZON,
                 identifier if session else None, 'session' if session else None, int(session), 0 if compose else None))
            if session:
                q.execute(f"""INSERT INTO {ATTEMPTS} (message_id,attempt,channel,started_at,outcome)
                    VALUES (%s,1,'session',%s,'delivering')""", (identifier, now))
            return state

    @staticmethod
    def text(message):
        identifier, text = json.loads(content_box().decrypt(message['body']))
        if identifier != message['id']:
            raise ValueError('message_content_mismatch')
        return text

    def message(self, identifier):
        with database('monitor') as db, db.cursor(dictionary=True) as q:
            q.execute(f'SELECT * FROM {MESSAGES} WHERE id=%s', (identifier,))
            return q.fetchone()

    def correlation(self, assistant, account, *, reply_to=None, named=None):
        with database('monitor') as db, db.cursor(dictionary=True) as q:
            if reply_to:
                q.execute(f"""SELECT c.*,m.kind AS reply_kind FROM {MESSAGES} m JOIN {CONVERSATIONS} c
                    ON c.id=m.conversation_id WHERE m.id=%s AND m.direction='to_recipient'
                    AND c.assistant_id=%s AND c.recipient_account=%s
                    AND m.state IN ('delivering','delivered','uncertain') AND c.state='open' AND c.active_until>%s""",
                    (reply_to, assistant, account, self.clock()))
                return q.fetchone()
            q.execute(f"""SELECT * FROM {CONVERSATIONS} WHERE assistant_id=%s AND recipient_account=%s
                AND origin IN ('consultation','internal') AND state='open' AND active_until>%s
                AND (%s IS NULL OR caller_username=%s)
                AND EXISTS (SELECT 1 FROM {MESSAGES} m WHERE m.conversation_id={CONVERSATIONS}.id
                    AND m.direction='to_recipient' AND m.state IN ('delivering','delivered','uncertain')
                    AND (consultation_until>%s OR m.kind IN ('question','answer','relay')))
                ORDER BY created_at DESC LIMIT 2""", (assistant, account, self.clock(), named, named, self.clock()))
            rows = q.fetchall()
            if len(rows) == 1:
                return rows[0]
            return {'ambiguous': True} if rows else None

    def history(self, conversation, limit, hours, before):
        with database('monitor') as db, db.cursor(dictionary=True) as q:
            q.execute(f"""SELECT id,direction,body FROM {MESSAGES}
                WHERE conversation_id=%s AND kind='chat_turn' AND body IS NOT NULL
                  AND created_at >= %s AND sequence < %s AND state='delivered'
                ORDER BY sequence DESC LIMIT %s""",
                (conversation, self.clock()-timedelta(hours=hours), before, limit))
            return [{'role': 'user' if row['direction']=='to_caller' else 'assistant',
                     'content': self.text(row)} for row in reversed(q.fetchall())]

    def claim(self):
        now = self.clock()
        with database('monitor') as db, db.cursor(dictionary=True) as q:
            q.execute(f"""SELECT m.* FROM {MESSAGES} m
                WHERE m.state IN ('pending','retry_scheduled','uncertain','delivering') AND m.next_at<=%s
                AND (m.expires_at<=%s OR NOT EXISTS (
                    SELECT 1 FROM {MESSAGES} older
                    WHERE older.conversation_id=m.conversation_id AND older.direction=m.direction
                      AND older.sequence<m.sequence AND older.state NOT IN ('delivered','failed')))
                ORDER BY m.next_at,m.sequence LIMIT 1 FOR UPDATE SKIP LOCKED""", (now, now))
            row = q.fetchone()
            if row is None:
                return None
            if row['state'] == 'delivering' and row['channel']:
                q.execute(f"""UPDATE {ATTEMPTS} SET outcome='uncertain',finished_at=%s,
                    error_code='delivery_interrupted' WHERE message_id=%s AND attempt=%s AND outcome='delivering'""",
                    (now, row['id'], row['attempts']))
                row['state'] = 'uncertain'
            if row['state'] == 'delivering':
                row['state'] = 'pending'
            lease = uuid.uuid4().hex
            q.execute(f"""UPDATE {MESSAGES} SET state='delivering',lease=%s,next_at=%s,
                revision=revision+1 WHERE id=%s""", (lease, now+LEASE, row['id']))
            q.execute(f'SELECT * FROM {CONVERSATIONS} WHERE id=%s', (row['conversation_id'],))
            row.update(lease=lease, conversation=q.fetchone())
            return row

    def start_composition(self, message):
        # Charge the attempt before contacting the provider, even across a crash.
        with database('monitor') as db, db.cursor() as q:
            q.execute(f"""UPDATE {MESSAGES} SET compose_attempts=compose_attempts+1
                WHERE id=%s AND lease=%s AND next_at>%s AND compose_attempts=%s""",
                (message['id'], message['lease'], self.clock(), message['compose_attempts']))
            if q.rowcount != 1:
                raise ValueError('delivery_lease_expired')
            message['compose_attempts'] += 1

    def finish_composition(self, message, text):
        # Keep the pre-written, localized failure notice if generation failed.
        body = message['body']
        if text:
            body = bytes(content_box().encrypt(json.dumps([message['id'], text.strip()], ensure_ascii=False).encode()))
        with database('monitor') as db, db.cursor() as q:
            q.execute(f"""UPDATE {MESSAGES} SET body=%s,compose_attempts=NULL,error_code=NULL
                WHERE id=%s AND lease=%s AND next_at>%s AND compose_attempts IS NOT NULL""",
                (body, message['id'], message['lease'], self.clock()))
            if q.rowcount != 1:
                raise ValueError('delivery_lease_expired')
            message.update(body=body, compose_attempts=None)

    def attempt(self, message, channel):
        with database('monitor') as db, db.cursor() as q:
            number = message['attempts'] + 1
            q.execute(f"""UPDATE {MESSAGES} SET channel=%s,attempts=%s,next_at=%s,receipt_id=NULL
                WHERE id=%s AND lease=%s AND next_at>%s""",
                (channel, number, self.clock()+LEASE, message['id'], message['lease'], self.clock()))
            if q.rowcount != 1:
                raise ValueError('delivery_lease_expired')
            q.execute(f"""INSERT INTO {ATTEMPTS} (message_id,attempt,channel,started_at,outcome)
                VALUES (%s,%s,%s,%s,'delivering')""", (message['id'], number, channel, self.clock()))
            message.update(channel=channel, attempts=number)

    def audio_batch(self, message, channel, text):
        now = self.clock()
        with database('monitor') as db, db.cursor(dictionary=True) as q:
            q.execute(f'SELECT id FROM {CONVERSATIONS} WHERE id=%s FOR UPDATE', (message['conversation_id'],))
            q.fetchone()
            q.execute(f"""SELECT * FROM {MESSAGES} WHERE conversation_id=%s AND direction=%s
                AND sequence>%s ORDER BY sequence LIMIT 4 FOR UPDATE""",
                (message['conversation_id'], message['direction'], message['sequence']))
            following = q.fetchall()
            batch = [message]
            for row in following:
                if (row['kind'] not in FORWARDABLE or row['state'] != 'pending'
                        or row['expires_at'] <= now or row['next_at'] > now):
                    break
                combined = text + '\n\n' + self.text(row)
                if len(combined.encode()) > 600:
                    break
                text = combined
                batch.append({**row, 'lease': message['lease'], 'conversation': message['conversation']})
            for index, row in enumerate(batch):
                condition = "lease=%s AND next_at>%s" if index == 0 else "state=%s AND next_at<=%s"
                guard = (row['lease'], now) if index == 0 else ('pending', now)
                attempt = row['attempts']+1
                q.execute(f"""UPDATE {MESSAGES} SET state='delivering',lease=%s,next_at=%s,
                    channel=%s,attempts=%s,receipt_id=%s,revision=revision+1
                    WHERE id=%s AND {condition}""",
                    (row['lease'], now+LEASE, channel, attempt, message['id'], row['id'], *guard))
                if q.rowcount != 1:
                    raise ValueError('delivery_lease_expired')
                q.execute(f"""INSERT INTO {ATTEMPTS} (message_id,attempt,channel,started_at,outcome)
                    VALUES (%s,%s,%s,%s,'delivering')""", (row['id'], attempt, channel, now))
                row.update(channel=channel, receipt_id=message['id'], attempts=attempt)
            return batch, text

    def channel_attempts(self, identifier, channel):
        with database('monitor') as db, db.cursor() as q:
            q.execute(f'SELECT COUNT(*) FROM {ATTEMPTS} WHERE message_id=%s AND channel=%s', (identifier, channel))
            return q.fetchone()[0]

    def finish_attempt(self, message, outcome, error=None):
        with database('monitor') as db, db.cursor() as q:
            q.execute(f"""UPDATE {ATTEMPTS} a JOIN {MESSAGES} m ON m.id=a.message_id
                SET a.outcome=%s,a.error_code=%s,a.finished_at=%s
                WHERE m.id=%s AND m.lease=%s AND a.attempt=%s""",
                (outcome, error, self.clock(), message['id'], message['lease'], message['attempts']))
            if outcome in ('unavailable', 'retry'):
                q.execute(f'UPDATE {MESSAGES} SET channel=NULL WHERE id=%s AND lease=%s',
                          (message['id'], message['lease']))

    def complete(self, message, state, *, error=None, next_at=None, outcome=None):
        with database('monitor') as db, db.cursor() as q:
            q.execute(f"""UPDATE {MESSAGES} SET state=%s,error_code=%s,next_at=%s,lease=NULL,
                revision=revision+1 WHERE id=%s AND lease=%s""",
                (state, error, next_at, message['id'], message['lease']))
            updated = q.rowcount == 1
            if updated and outcome:
                q.execute(f"""UPDATE {ATTEMPTS} SET outcome=%s,error_code=%s,
                    finished_at=%s WHERE message_id=%s AND attempt=%s""",
                    (outcome, error, self.clock(), message['id'], message['attempts']))
            return updated
