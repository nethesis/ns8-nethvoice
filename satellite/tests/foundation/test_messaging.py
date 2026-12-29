"""Exercise the delivery scheduler against a disposable migrated MariaDB."""
import asyncio
import os
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, time, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from zoneinfo import ZoneInfo

import pytest

from voice_agent.consultation_transport import ConsultationNotSent
from voice_agent.message_audio import next_work_time
from voice_agent.message_store import LEASE, MessageStore, stable_id
from voice_agent.messaging import Messaging


def test_working_hours_observe_weekends_and_local_time():
    start, end = time(9), time(18)
    zone = ZoneInfo('Europe/Rome')
    friday_evening = datetime(2026, 10, 23, 16, 1)
    # The clocks change from CEST to CET on this weekend.
    assert next_work_time(friday_evening, zone, start, end) == datetime(2026, 10, 26, 8)
    monday = datetime(2026, 10, 26, 10)
    assert next_work_time(monday, zone, start, end) == monday


@pytest.fixture
def store(monkeypatch):
    if not os.getenv('M0_TEST_PORT'):
        pytest.skip('disposable MariaDB not selected')
    import mysql.connector
    import voice_agent.message_store as module

    @contextmanager
    def connect(role):
        db = mysql.connector.connect(host='127.0.0.1', port=int(os.environ['M0_TEST_PORT']),
                                     user='root', password='', time_zone='+00:00')
        try:
            yield db
            db.commit()
        finally:
            db.close()

    monkeypatch.setattr(module, 'database', connect)
    monkeypatch.setenv('SATELLITE_AGENT_CONFIG_KEY', 'disposable-test-key')
    clock = SimpleNamespace(now=datetime(2026, 1, 10))
    db = MessageStore(lambda: clock.now)
    yield db, clock
    with connect('monitor') as conn, conn.cursor() as q:
        for table in (module.ATTEMPTS, module.MESSAGES, module.CONVERSATIONS, module.SESSIONS, module.CURSORS):
            q.execute(f'DELETE FROM {table}')


def recipient():
    return {'account_id': 21, 'recipient_id': 'bob', 'mainextension': '203',
            'chat_allowed': True, 'messaging_allowed': True, 'voicemail_enabled': True, 'deposit_allowed': True,
            'effective_presence': 'online', 'device_state': '0'}


def conversation(db):
    identifier = uuid.uuid4().hex
    db.open(identifier, 'receptionist', 'assistant', recipient())
    return identifier


def test_order_idempotency_encryption_and_recovery(store):
    db, clock = store
    conversation_id = conversation(db)
    one, two = [stable_id(conversation_id, key) for key in ('one', 'two')]
    assert db.append(conversation_id, one, 'to_recipient', 'relay', 'private payload') == 'pending'
    assert db.append(conversation_id, one, 'to_recipient', 'relay', 'private payload') == 'pending'
    db.append(conversation_id, two, 'to_recipient', 'relay', 'second')
    raw = db.message(one)
    assert b'private payload' not in raw['body']
    assert db.text(raw) == 'private payload'
    with ThreadPoolExecutor(max_workers=2) as workers:
        claims = list(workers.map(lambda _: db.claim(), range(2)))
    first, = [message for message in claims if message]
    assert first['id'] == one
    db.attempt(first, 'chat')
    clock.now += LEASE
    recovered = db.claim()
    assert recovered['id'] == one
    assert recovered['attempts'] == 1
    assert recovered['state'] == 'uncertain'
    assert not db.complete(first, 'delivered')
    assert db.complete(recovered, 'delivered', outcome='delivered')
    assert db.claim()['id'] == two


def test_destinations_and_explicit_replies_are_isolated(store):
    db, clock = store
    first, second = [conversation(db) for _ in range(2)]
    ids = []
    for c in (first, second):
        ids.append(uuid.uuid4().hex)
        db.append(c, ids[-1], 'to_recipient', 'invitation', 'Private prompt', observed=True)
    assert db.correlation('assistant', 21) == {'ambiguous': True}
    assert db.correlation('assistant', 21, reply_to=ids[1])['id'] == second
    assert db.correlation('assistant', 22, reply_to=ids[1]) is None
    assert db.correlation('other', 21, reply_to=ids[1]) is None
    clock.now += timedelta(hours=48)
    assert db.correlation('assistant', 21, reply_to=ids[1]) is None


@pytest.mark.asyncio
async def test_delivery_never_resends_after_uncertain_archive_write(store, monkeypatch):
    db, clock = store
    conversation_id = conversation(db)
    identifier = stable_id(conversation_id, 'message')
    db.append(conversation_id, identifier, 'to_recipient', 'relay', 'Synthetic')
    client = SimpleNamespace(recipient=AsyncMock(return_value=recipient()),
                             direct_send=AsyncMock(side_effect=TimeoutError),
                             direct_status=AsyncMock(return_value=False))
    service = Messaging(None, client, db)
    monkeypatch.setattr(service, 'db_snapshot', AsyncMock(return_value={'agent_id': 'assistant'}))
    monkeypatch.setattr(db, 'settings', lambda _: {'internal_enabled': True, 'chat_enabled': True})
    await service.deliver(db.claim())
    assert db.message(identifier)['state'] == 'uncertain'
    clock.now += timedelta(seconds=31)
    client.direct_status.return_value = True
    restarted = Messaging(None, client, db)
    await restarted.deliver(db.claim())
    assert db.message(identifier)['state'] == 'delivered'
    client.direct_send.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize('expires, changed', [(True, False), (False, True), (False, False)])
async def test_expiry_ownership_and_channel_fallback(store, monkeypatch, expires, changed):
    db, clock = store
    conversation_id = conversation(db)
    identifier = stable_id(conversation_id, 'message')
    db.append(conversation_id, identifier, 'to_recipient', 'relay', 'Synthetic')
    current = recipient()
    if changed:
        current['account_id'] = 999
    client = SimpleNamespace(recipient=AsyncMock(return_value=current),
                             direct_send=AsyncMock(side_effect=ConsultationNotSent))
    voicemail = SimpleNamespace(send=AsyncMock(return_value=True))
    service = Messaging(None, client, db, voicemail=voicemail)
    monkeypatch.setattr(service, 'db_snapshot', AsyncMock(return_value={'agent_id': 'assistant'}))
    monkeypatch.setattr(db, 'settings', lambda _: {
        'internal_enabled': True, 'chat_enabled': True, 'voicemail_enabled': True})
    if expires:
        clock.now += timedelta(hours=48)
    await service.deliver(db.claim())
    message = db.message(identifier)
    if expires or changed:
        assert message['state'] == 'failed'
        assert message['error_code'] == ('delivery_expired' if expires else 'recipient_unauthorized')
        client.direct_send.assert_not_awaited()
        voicemail.send.assert_not_awaited()
    else:
        assert message['state'] == 'delivered'
        assert message['channel'] == 'voicemail'
        assert message['attempts'] == 2


def test_audio_batch_preserves_direction_and_reconciles_every_member(store):
    db, clock = store
    conversation_id = conversation(db)
    one, two, last = (stable_id(conversation_id, key) for key in ('one', 'two', 'last'))
    db.append(conversation_id, one, 'to_recipient', 'relay', 'first')
    db.append(conversation_id, two, 'to_recipient', 'answer', 'second')
    db.append(conversation_id, last, 'to_recipient', 'instructions', 'private')
    first = db.claim()
    batch, combined = db.audio_batch(first, 'voicemail', db.text(first))
    assert [message['id'] for message in batch] == [one, two]
    assert combined == 'first\n\nsecond'
    assert db.claim() is None
    clock.now += LEASE
    for identifier in (one, two):
        recovered = db.claim()
        assert recovered['id'] == identifier
        assert recovered['state'] == 'uncertain'
        assert recovered['receipt_id'] == one
        assert db.complete(recovered, 'delivered', outcome='delivered')
    assert db.claim()['id'] == last


@pytest.mark.asyncio
async def test_callback_authentication_and_playback_events(monkeypatch):
    from voice_agent import message_audio
    from voice_agent.message_audio import PhoneDelivery

    timeout = asyncio.timeout
    deadlines = []

    def track_timeout(delay):
        deadlines.append(delay)
        return timeout(delay)

    monkeypatch.setattr(message_audio.asyncio, 'timeout', track_timeout)
    monkeypatch.setattr(message_audio, 'admit_work', lambda: SimpleNamespace(close=lambda: None))
    audio = SimpleNamespace(
        stage=AsyncMock(return_value=({'context': 'default'}, 0.1)),
        request=AsyncMock(),
        messaging=SimpleNamespace(authorized=AsyncMock(return_value={**recipient(), 'callback_allowed': True})),
    )
    ari = SimpleNamespace(get_variable=AsyncMock(return_value='203'), hangup=AsyncMock())
    adapter = PhoneDelivery(audio, ari)

    async def originate(channel, identifier, extension, mailbox):
        assert mailbox == '203@default'
        assert adapter.event({'type': 'StasisStart', 'channel': {
            'id': channel, 'state': 'Up', 'dialplan': {'context': 'voice-agent-message-callback'}},
            'args': ['message_callback', identifier]})

    async def play(channel, playback, identifier):
        assert ari.get_variable.await_args.args == (channel, 'AUTH_MAILBOX')
        assert adapter.event({'type': 'PlaybackFinished', 'playback': {'id': playback, 'state': 'done'}})

    ari.originate_message_callback = originate
    ari.play_message = AsyncMock(side_effect=play)
    message = {'id': 'a'*32}
    assert await adapter.send(message, recipient(), 'synthetic')
    assert deadlines == [20 + 38]
    ari.hangup.assert_awaited_once()
    ari.get_variable.return_value = '204'
    with pytest.raises(ConsultationNotSent):
        await adapter.send(message, recipient(), 'synthetic')
    ari.play_message.assert_awaited_once()


def chat_setup(db, clock, monkeypatch):
    settings = {'agent_id': 'assistant', 'chat_enabled': True, 'internal_enabled': True,
                'chat_since': clock.now, 'context_messages': 30, 'context_hours': 24}
    people = {'bob': recipient(), 'alice': dict(recipient(), account_id=22, recipient_id='alice', mainextension='204')}
    client = SimpleNamespace(account=AsyncMock(side_effect=people.get),
                             recipient=AsyncMock(side_effect=lambda ext: people['bob' if ext == '203' else 'alice']),
                             direct_replies=AsyncMock(), direct_send=AsyncMock(return_value=True),
                             direct_status=AsyncMock(return_value=False))
    service = Messaging(None, client, db)
    monkeypatch.setattr(service, 'db_snapshot', AsyncMock(return_value={'conversation': {'language': 'en'}}))
    monkeypatch.setattr(db, 'settings', lambda _: settings)
    return service, client, settings


def incoming(user='bob', index=1, text='Hello', reference=''):
    return {'user': user, 'cursor': 1768003200000000 + index, 'id': f'chat-{index}',
            'text': text, 'reply_to': reference}


@pytest.mark.asyncio
async def test_poll_persists_chat_response_and_replay_is_idempotent(store, monkeypatch):
    db, clock = store
    service, client, settings = chat_setup(db, clock, monkeypatch)
    reply = incoming()
    client.direct_replies.return_value = {'replies': [reply], 'cursor': reply['cursor']}
    service.compose = AsyncMock(return_value='Hello Bob')
    await service.poll(settings)
    assert db.cursor('assistant', settings['chat_since']) == reply['cursor']
    service.compose.assert_not_awaited()
    job = db.claim()
    assert db.text(db.message(job['reply_to'])) == 'Hello'
    await service.deliver(job)
    await service.deliver(db.claim())
    await service.poll(settings)
    assert db.claim() is None
    service.compose.assert_awaited_once_with(settings, 'Hello', history=[])
    client.direct_send.assert_awaited_once()
    assert client.direct_send.await_args.args[-1] == 'Hello Bob'
    assert db.message(job['id'])['transport_reply_to'] == 'chat-1'


@pytest.mark.asyncio
async def test_bad_provider_turn_backs_off_without_blocking_others(store, monkeypatch):
    db, clock = store
    service, client, settings = chat_setup(db, clock, monkeypatch)
    batch = [incoming(), incoming('alice', 2, 'Morning')]
    client.direct_replies.return_value = {'replies': batch, 'cursor': batch[-1]['cursor']}
    rejected = ValueError('chat_provider_unavailable')
    service.compose = AsyncMock(side_effect=[rejected, 'Morning Alice', rejected, rejected])
    await service.poll(settings)
    assert db.cursor('assistant', settings['chat_since']) == batch[-1]['cursor']
    first = db.claim()
    await service.deliver(first)
    assert db.message(first['id'])['next_at'] == clock.now + timedelta(seconds=5)
    await service.deliver(db.claim())
    await service.deliver(db.claim())
    assert client.direct_send.await_args.args[-1] == 'Morning Alice'
    for delay in (5, 20):
        assert db.claim() is None
        clock.now += timedelta(seconds=delay)
        await service.deliver(db.claim())
    await service.deliver(db.claim())
    assert service.compose.await_count == 4
    assert client.direct_send.await_count == 2
    assert 'cannot answer' in client.direct_send.await_args.args[-1]
    assert db.claim() is None


@pytest.mark.asyncio
async def test_uncertain_chat_turn_releases_following_answers_without_resend(store, monkeypatch):
    db, clock = store
    service, client, _ = chat_setup(db, clock, monkeypatch)
    c = uuid.uuid4().hex
    db.open(c, 'assistant', 'assistant', recipient(), caller=recipient(), origin='chat')
    for key in ('one', 'two'):
        db.append(c, stable_id(c, key), 'to_recipient', 'chat_turn', key)
    client.direct_send.side_effect = [TimeoutError, True]
    await service.deliver(db.claim())
    assert db.claim() is None
    clock.now += timedelta(minutes=2)
    await service.deliver(db.claim())
    assert db.message(stable_id(c, 'one'))['error_code'] == 'delivery_unverified'
    await service.deliver(db.claim())
    assert [call.args[-1] for call in client.direct_send.await_args_list] == ['one', 'two']


@pytest.mark.asyncio
async def test_full_consultation_inbox_does_not_stop_polling(store, monkeypatch):
    db, clock = store
    service, client, settings = chat_setup(db, clock, monkeypatch)
    c = conversation(db)
    prompt = stable_id(c, 'prompt')
    db.append(c, prompt, 'to_recipient', 'invitation', 'Accept?', observed=True)
    inbox = asyncio.Queue(maxsize=1)
    service.live[c] = SimpleNamespace(id=c, state='chat', owns_request=lambda: True, chat_started=True,
                                      chat_prompt=4, chat_closing=False, active_message=prompt, inbox=inbox)
    replies = [incoming(index=i, text='Accept', reference=prompt) for i in (1, 2)]
    replies.append(incoming('alice', 3))
    client.direct_replies.return_value = {'replies': replies, 'cursor': replies[-1]['cursor']}
    await asyncio.wait_for(service.poll(settings), 3)
    assert db.cursor('assistant', settings['chat_since']) == replies[-1]['cursor']
    assert inbox.get_nowait()['chat_prompt'] == 4
    overflow = db.claim()
    assert 'cannot answer' in db.text(overflow)
    assert db.claim()['conversation']['recipient_username'] == 'alice'


@pytest.mark.asyncio
@pytest.mark.parametrize('change', ['permission', 'policy', 'owner', None])
async def test_session_only_late_relay_rechecks_sender(store, monkeypatch, change):
    db, clock = store
    service, client, settings = chat_setup(db, clock, monkeypatch)
    c = conversation(db)
    prompt = stable_id(c, 'prompt')
    db.append(c, prompt, 'to_recipient', 'invitation', 'Accept?', observed=True)
    caller = SimpleNamespace(adapter=AsyncMock(), terminal=False, caller_left=False, ending_by_agent=False,
                             message_lock=asyncio.Lock())
    service.live[c] = SimpleNamespace(owns_request=lambda: False, owns_caller=lambda: True,
                                      held=False, caller=caller, releasing=False)
    service.compose = AsyncMock(return_value='Bob will call back.')
    await service.receive(settings, incoming(text='I will call back.', reference=prompt))
    if change == 'policy':
        settings['internal_enabled'] = False
    elif change:
        current = recipient()
        current.update({'messaging_allowed': False} if change == 'permission' else {'account_id': 99})
        client.recipient.side_effect = None
        client.recipient.return_value = current
    job = db.claim()
    await service.deliver(job)
    assert caller.adapter.consultation_say.await_count == int(change is None)
    assert db.message(job['id'])['state'] == ('failed' if change else 'delivered')
    client.direct_send.assert_not_awaited()


@pytest.mark.asyncio
async def test_unmapped_local_device_is_anonymous_only_on_directory_not_found():
    from voice_agent.consultation_transport import RecipientNotFound
    controller = SimpleNamespace(get_variable=AsyncMock(side_effect=['203', '', '203'] * 2))
    client = SimpleNamespace(recipient=AsyncMock(side_effect=[RecipientNotFound('missing', 404), TimeoutError]))
    service = Messaging(SimpleNamespace(controller=controller), client)
    channel = {'name': 'PJSIP/203', 'id': 'call'}
    assert await service.identify_caller(channel) is None
    with pytest.raises(TimeoutError):
        await service.identify_caller(channel)


@pytest.mark.asyncio
@pytest.mark.parametrize('caller,expected', [(None, 'An unverified caller'), (recipient(), 'bob')])
async def test_leave_does_not_trust_presented_name(caller, expected):
    service = Messaging(None, None)
    service.enqueue = AsyncMock()
    service.can_receive = AsyncMock(return_value=True)
    call = SimpleNamespace(caller_name='Forged', message_identity=caller, caller_turn=1, terminal=False,
                           caller_left=False, assistant_snapshot={'conversation': {'language': 'en'}})
    c = SimpleNamespace(id=uuid.uuid4().hex, caller=call, persistent=True, state='declined')
    assert (await service.leave(call, c, 'hello', 1))['outcome'] == 'queued'
    assert service.enqueue.await_args.args[-1] == expected + ' asked me to tell you: hello'


@pytest.mark.asyncio
@pytest.mark.parametrize('error', ['tts_unavailable', 'audio_delivery_unavailable', 'mailbox_unavailable'])
async def test_voicemail_retries_only_temporary_predeposit_errors(store, monkeypatch, error):
    db, clock = store
    service, client, settings = chat_setup(db, clock, monkeypatch)
    settings.update(chat_enabled=False, voicemail_enabled=True)
    service.voicemail = SimpleNamespace(send=AsyncMock(side_effect=[ConsultationNotSent(error), True]))
    c = conversation(db)
    identifier = stable_id(c, 'relay')
    db.append(c, identifier, 'to_recipient', 'relay', 'hello')
    await service.deliver(db.claim())
    if error == 'mailbox_unavailable':
        assert db.message(identifier)['state'] == 'failed'
        return
    assert db.message(identifier)['state'] == 'retry_scheduled'
    assert db.claim() is None
    clock.now += timedelta(minutes=15)
    await service.deliver(db.claim())
    assert db.message(identifier)['state'] == 'delivered'
    assert service.voicemail.send.await_count == 2


@pytest.mark.asyncio
async def test_poll_routes_named_message_once_and_never_treats_late_acceptance_as_a_relay(store, monkeypatch):
    db, clock = store
    service, client, settings = chat_setup(db, clock, monkeypatch)
    service.compose = AsyncMock()
    named = incoming(text='@alice The meeting has moved.')
    client.direct_replies.return_value = {'replies': [named], 'cursor': named['cursor']}
    await service.poll(settings)
    await service.poll(settings)
    relay = db.claim()
    assert relay['kind'] == 'relay' and relay['conversation']['recipient_username'] == 'alice'
    assert db.text(relay) == 'bob asked me to tell you: The meeting has moved.'
    await service.deliver(relay)
    await service.deliver(db.claim())
    assert db.claim() is None
    await service.receive(settings, incoming('alice', 2, 'Accept', relay['id']))
    assert 'has ended' in db.text(db.claim())
    service.compose.assert_not_awaited()


@pytest.mark.asyncio
async def test_deferred_provider_retry_survives_restart_and_archive_replay(store, monkeypatch):
    db, clock = store
    service, client, settings = chat_setup(db, clock, monkeypatch)
    reply = incoming()
    client.direct_replies.return_value = {'replies': [reply], 'cursor': reply['cursor']}
    settings['chat_model'] = 'synthetic'
    service.db_snapshot.return_value = {'provider_binding_id': 'example', 'provider': 'openai',
                                        'conversation': {'language': 'en', 'instructions': 'Answer briefly.'}}
    service.runtime = SimpleNamespace(storage=SimpleNamespace(
        binding=lambda _: {'provider': 'openai', 'api_key': 'synthetic'}))
    session = MagicMock()
    session.post.return_value.__aenter__.return_value = SimpleNamespace(status=429)
    monkeypatch.setattr('voice_agent.messaging.aiohttp.ClientSession',
                        MagicMock(return_value=MagicMock(__aenter__=AsyncMock(return_value=session))))
    await service.poll(settings)
    job = db.claim()
    await service.deliver(job)
    session.post.assert_called_once()
    assert db.message(job['id'])['compose_attempts'] == 1
    restarted = Messaging(None, client, db)
    restarted.db_snapshot = service.db_snapshot
    restarted.compose = AsyncMock(return_value='Recovered')
    await restarted.poll(settings)
    assert db.claim() is None
    clock.now += timedelta(seconds=5)
    await restarted.deliver(db.claim())
    await restarted.deliver(db.claim())
    assert db.message(job['id'])['state'] == 'delivered'
    assert client.direct_send.await_args.args[-1] == 'Recovered'
    client.direct_send.assert_awaited_once()
    restarted.compose.assert_awaited_once()
    assert db.claim() is None


@pytest.mark.asyncio
@pytest.mark.parametrize('status,reason', [(429, 'tts_unavailable'), (503, 'tts_unavailable'), (401, 'tts_rejected')])
async def test_synthesis_distinguishes_service_outage_from_rejected_credentials(monkeypatch, status, reason):
    from voice_agent.message_audio import AudioService

    monkeypatch.setenv('DEEPGRAM_API_KEY', 'synthetic')
    service = SimpleNamespace(destination=lambda _: ('assistant',),
                              db_snapshot=AsyncMock(return_value={'conversation': {'language': 'en'}}))
    session = MagicMock()
    session.post.return_value.__aenter__.return_value = SimpleNamespace(status=status)
    monkeypatch.setattr('voice_agent.message_audio.aiohttp.ClientSession',
                        MagicMock(return_value=MagicMock(__aenter__=AsyncMock(return_value=session))))
    with pytest.raises(ConsultationNotSent, match=reason):
        await AudioService(service).tts({}, 'hello')
