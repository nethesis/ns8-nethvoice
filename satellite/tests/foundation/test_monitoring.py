import asyncio
import json
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import MagicMock

import pytest
from voice_agent.monitoring import Monitoring, MAX_PENDING, RESERVED


def test_queue_is_bounded_and_degradation_is_detectable():
    monitor=Monitoring(MagicMock())
    for number in range(MAX_PENDING+10):
        monitor.emit(str(uuid.uuid4()),'admitted',key=str(number))
    assert monitor.queue.qsize()==MAX_PENDING-RESERVED
    assert len(monitor.pending)==MAX_PENDING-RESERVED
    assert monitor.degraded
    for number in range(32):
        monitor.emit(str(uuid.uuid4()),'completed',outcome='completed',key=str(number))
    assert monitor.queue.qsize()==MAX_PENDING-RESERVED+32


@pytest.mark.asyncio
async def test_capacity_gap_survives_restart(tmp_path):
    before=Monitoring(MagicMock(),tmp_path)
    for number in range(MAX_PENDING-RESERVED+1):
        before.emit(str(uuid.uuid4()),'admitted',key=str(number))
    await asyncio.to_thread(before._persist_marker)
    assert Monitoring(MagicMock(),tmp_path).degraded


@pytest.mark.asyncio
async def test_degraded_marker_clears_once_storage_answers(tmp_path):
    (tmp_path / 'monitoring-degraded').touch()
    monitor = Monitoring(MagicMock(), tmp_path)
    assert monitor.degraded
    await monitor.start()
    assert monitor.mark_healthy() and not monitor.degraded
    await monitor.stop()
    assert not (tmp_path / 'monitoring-degraded').exists()
    assert not Monitoring(MagicMock(), tmp_path).degraded


def test_degraded_state_stays_while_events_wait_or_the_spool_fails(tmp_path):
    monitor = Monitoring(MagicMock(), tmp_path)
    monitor.mark_degraded()
    monitor.emit(str(uuid.uuid4()), 'admitted')
    assert not monitor.mark_healthy() and monitor.degraded
    monitor.pending.clear()
    monitor.spool_disabled = True
    assert not monitor.mark_healthy() and monitor.degraded


@pytest.mark.asyncio
async def test_written_event_after_an_outage_clears_degraded(tmp_path):
    from mysql.connector.errors import InterfaceError
    storage = MagicMock()
    storage.event.side_effect = [InterfaceError(errno=2003, msg='refused'), None]
    monitor = Monitoring(storage, tmp_path)
    await monitor.start()
    monitor.emit(str(uuid.uuid4()), 'completed', outcome='completed')
    await asyncio.wait_for(monitor.queue.join(), 3)
    assert monitor.retries == 1 and not monitor.degraded
    await monitor.stop()
    assert not (tmp_path / 'monitoring-degraded').exists()


def test_existing_container_volume_becomes_private(tmp_path):
    tmp_path.chmod(0o755)
    Monitoring(MagicMock(),tmp_path)
    assert tmp_path.stat().st_mode & 0o777==0o700


@pytest.mark.asyncio
async def test_private_outbox_recovers_idempotent_metadata_after_restart(tmp_path):
    run_id=str(uuid.uuid4())
    before=Monitoring(MagicMock(),tmp_path)
    before.emit(run_id,'tool_denied',error='tool_denied',key='synthetic-invocation')
    await asyncio.to_thread(before._persist, next(iter(before.pending.values())))
    files=list(tmp_path.glob('*.json'))
    assert len(files)==1 and files[0].stat().st_mode & 0o777==0o600
    event=json.loads(files[0].read_text())
    assert set(event)=={'event_id','run_id','event_type','outcome','error_code','tool_id','destination_id','occurred_at','monitoring_version'}
    storage=MagicMock()
    after=Monitoring(storage,tmp_path)
    await after.start()
    await asyncio.wait_for(after.queue.join(),timeout=1)
    storage.event.assert_called_once_with(event)
    assert not list(tmp_path.glob('*.json'))
    await after.stop()

@pytest.mark.asyncio
async def test_permanent_rejection_then_good_event_survives_restart(tmp_path):
    from mysql.connector.errors import DataError
    storage = MagicMock()
    run = str(uuid.uuid4())

    def write(event):
        if event['event_type'] == 'tool_started':
            raise DataError(errno=1406, msg='rejected row')

    storage.event.side_effect = write
    monitor = Monitoring(storage, tmp_path)
    await monitor.start()
    monitor.emit(run, 'tool_started')
    monitor.emit(run, 'completed', outcome='completed')
    await asyncio.wait_for(monitor.queue.join(), 1)
    assert [c.args[0]['event_type'] for c in storage.event.call_args_list] == ['tool_started', 'completed', 'trace_gap']
    assert monitor.dropped == 1 and monitor.retries == 0
    await monitor.stop()
    assert next(tmp_path.glob('*.rejected')).read_text() == run

    (tmp_path / 'invalid.json').write_text('private malformed payload')
    after = Monitoring(storage, tmp_path)
    await after.start()
    after.emit(run, 'media_connected')
    await asyncio.wait_for(after.queue.join(), 1)
    assert not after.pending and not after.spool_disabled
    assert storage.event.call_args.args[0]['event_type'] == 'media_connected'
    assert not list(tmp_path.glob('*.json'))
    assert all('private' not in p.read_text() for p in tmp_path.glob('*.rejected'))
    await after.stop()

@pytest.mark.asyncio
async def test_database_rejection_during_startup_replay(tmp_path):
    run = str(uuid.uuid4())
    before = Monitoring(MagicMock(), tmp_path)
    before.emit(run, 'tool_started')
    before.emit(run, 'completed', outcome='completed')
    for event in before.pending.values():
        before._persist(event)
    storage = MagicMock()
    def write(event):
        if event['event_type'] == 'tool_started':
            raise ValueError('unsupported stored observation')
    storage.event.side_effect = write
    after = Monitoring(storage, tmp_path)
    await after.start()
    await asyncio.wait_for(after.queue.join(), 1)
    assert [item.args[0]['event_type'] for item in storage.event.call_args_list] == [
        'tool_started', 'completed', 'trace_gap']
    assert len(list(tmp_path.glob('*.rejected'))) == 1
    assert not list(tmp_path.glob('*.json'))
    await after.stop()


@pytest.mark.asyncio
async def test_slow_monitoring_database_leaves_spool_and_default_executor_available(tmp_path, monkeypatch):
    loop = asyncio.get_running_loop()
    loop.set_default_executor(ThreadPoolExecutor(max_workers=1))
    db_entered = asyncio.Event()
    release_db = threading.Event()
    disk_threads, db_threads = set(), set()
    storage = MagicMock()

    def write_to_db(event):
        db_threads.add(threading.current_thread())
        loop.call_soon_threadsafe(db_entered.set)
        assert release_db.wait(5)

    storage.event.side_effect = write_to_db
    monitor = Monitoring(storage, tmp_path)
    persist = monitor._persist

    def persist_on_disk(event):
        disk_threads.add(threading.current_thread())
        persist(event)

    monkeypatch.setattr(monitor, '_persist', persist_on_disk)
    run_id = str(uuid.uuid4())
    await monitor.start()
    try:
        assert monitor.emit(run_id, 'admitted')
        await asyncio.wait_for(db_entered.wait(), 1)
        assert monitor.emit(run_id, 'completed', outcome='completed')
        default_thread = await asyncio.wait_for(asyncio.to_thread(threading.current_thread), 1)
        await asyncio.wait_for(monitor.spool_queue.join(), 1)
        assert len(list(tmp_path.glob('*.json'))) == 2
        assert len(disk_threads | db_threads | {default_thread}) == 3
    finally:
        release_db.set()
        await monitor.stop()
    assert [call.args[0]['event_type'] for call in storage.event.call_args_list] == ['admitted', 'completed']
    assert not list(tmp_path.glob('*.json'))
