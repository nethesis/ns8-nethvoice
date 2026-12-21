"""Exercise the delivery scheduler against a disposable migrated MariaDB."""
import os
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, time, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock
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
        for table in (module.ATTEMPTS, module.MESSAGES, module.CONVERSATIONS, module.SESSIONS):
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
    ari.hangup.assert_awaited_once()
    ari.get_variable.return_value = '204'
    with pytest.raises(ConsultationNotSent):
        await adapter.send(message, recipient(), 'synthetic')
    ari.play_message.assert_awaited_once()
