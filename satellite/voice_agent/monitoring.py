"""Bounded metadata outbox. Spooling and DB retries never block the audio loop."""
import asyncio
import json
import logging
import os
import re
import uuid
import threading
from weakref import WeakValueDictionary
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from functools import partial
from pathlib import Path

from mysql.connector.errors import Error as DatabaseError

from .telemetry import PHASES, STATUSES, TOOLS, PROVIDER_CODES, USAGE_KEYS, retention_days, safe_error

EVENTS = frozenset(('admitted', 'provider_connected', 'media_connected', 'response_completed',
    'completed', 'fallback', 'failed', 'interrupted', 'tool_started', 'tool_completed',
    'tool_failed', 'tool_denied', 'transfer_requested', 'transfer_committed', 'transfer_failed',
    'transfer_uncertain', 'trace_started', 'trace_finished', 'trace_gap', 'usage_snapshot', 'provider_output',
    'transcription_failed', 'provider_warning'))
EVENTS = EVENTS | frozenset('consultation_' + state for state in ('announced','held','phone','phone_failed','chat','connecting','clarification','transferred','uncertain','replied','declined','unavailable','timed_out','cancelled','failed','recovery_failed'))
OUTCOMES = frozenset(('running', 'completed', 'fallback', 'failed', 'interrupted', 'transferred', 'ended_by_agent'))
BASE_FIELDS = {'event_id', 'run_id', 'event_type', 'outcome', 'error_code', 'tool_id', 'destination_id', 'occurred_at'}
DETAIL_FIELDS = {'result_count', 'source_ids', 'monitoring_version', 'span_id', 'parent_span_id', 'phase', 'status',
    'elapsed_ms', 'duration_ms', 'http_status', 'provider_code', 'usage_json', 'usage_complete',
    'run_duration_ms', 'trace_complete', 'first_output_ms'}
MAX_PENDING = 4096
RESERVED = 256
MAX_REJECTED = 32
MAX_BYTES = 16 * 1024 * 1024


def validate_event(event):
    if not isinstance(event, dict) or not BASE_FIELDS <= event.keys() or event.keys() - BASE_FIELDS - DETAIL_FIELDS:
        raise ValueError('invalid_outbox_event')
    if not all(isinstance(event.get(name),str) for name in ('event_id','run_id')):
        raise ValueError('invalid_outbox_event')
    for name in ('event_id', 'run_id', 'span_id', 'parent_span_id'):
        if event.get(name) is not None and str(uuid.UUID(event[name])) != event[name]:
            raise ValueError('invalid_outbox_event')
    if event['event_type'] not in EVENTS or (event['outcome'] is not None and event['outcome'] not in OUTCOMES):
        raise ValueError('invalid_outbox_event')
    if type(event.get('monitoring_version')) is not int or event['monitoring_version'] != 2:
        raise ValueError('invalid_outbox_event')
    if event['tool_id'] is not None and event['tool_id'] not in TOOLS:
        raise ValueError('invalid_outbox_event')
    if 'source_ids' in event:
        if not isinstance(event['source_ids'], str):
            raise ValueError('invalid_outbox_event')
        sources = event['source_ids'].split(',')
        if (event['tool_id'] != 'c0.search' or not 1 <= len(sources) <= 3
                or len(sources) != event.get('result_count') or any(str(uuid.UUID(s)) != s for s in sources)):
            raise ValueError('invalid_outbox_event')
    if event['destination_id'] is not None and not re.fullmatch(r'(extension|queue|ivr):[0-9]{1,20}', event['destination_id']):
        raise ValueError('invalid_outbox_event')
    kind = event['event_type']
    if kind in ('trace_started','trace_finished','provider_output','usage_snapshot','trace_gap') and event.get('monitoring_version') != 2:
        raise ValueError('invalid_outbox_event')
    if kind in ('trace_started','trace_finished'):
        if not event.get('span_id') or event.get('phase') not in PHASES or event.get('elapsed_ms') is None:
            raise ValueError('invalid_outbox_event')
        if kind == 'trace_started' and event.get('status') != 'running':
            raise ValueError('invalid_outbox_event')
        if kind == 'trace_finished' and (event.get('status') not in ('completed','failed','cancelled') or event.get('duration_ms') is None):
            raise ValueError('invalid_outbox_event')
    if kind == 'usage_snapshot' and (not event.get('usage_json') or 'usage_complete' not in event):
        raise ValueError('invalid_outbox_event')
    if kind == 'provider_output' and event.get('elapsed_ms') is None:
        raise ValueError('invalid_outbox_event')
    stamp = datetime.fromisoformat(event['occurred_at'])
    if stamp.tzinfo is None:
        raise ValueError('invalid_outbox_event')
    for name, allowed in (('phase', PHASES), ('status', STATUSES), ('provider_code', PROVIDER_CODES)):
        if event.get(name) is not None and event[name] not in allowed:
            raise ValueError('invalid_outbox_event')
    for name in ('elapsed_ms', 'duration_ms', 'run_duration_ms', 'first_output_ms', 'result_count', 'http_status'):
        value = event.get(name)
        maximum = 100 if name == 'result_count' else 599 if name == 'http_status' else 86400000
        minimum=100 if name=='http_status' else 0
        if value is not None and (type(value) is not int or not minimum <= value <= maximum):
            raise ValueError('invalid_outbox_event')
    for name in ('trace_complete', 'usage_complete'):
        if name in event and type(event[name]) is not bool:
            raise ValueError('invalid_outbox_event')
    if event.get('usage_json') is not None:
        usage = json.loads(event['usage_json'])
        if not isinstance(usage, dict) or usage.keys() - set(USAGE_KEYS):
            raise ValueError('invalid_outbox_event')
        for key, value in usage.items():
            if type(value) not in (int, float) or not 0 <= value <= 10**16 or (key != 'live_seconds' and type(value) is not int):
                raise ValueError('invalid_outbox_event')
    if event['error_code'] is not None:
        event['error_code'] = safe_error(event['error_code'])
    if len(json.dumps(event).encode()) > 4096:
        raise ValueError('invalid_outbox_event')
    return event


class Monitoring:
    def __init__(self, storage, directory=None):
        self.storage = storage
        self.queue = asyncio.Queue(maxsize=MAX_PENDING)
        self.spool_queue = asyncio.Queue(maxsize=MAX_PENDING)
        self.traces = WeakValueDictionary()
        self.delivery_gap = False
        self.failed_checks = set()
        self.legacy_marker = False
        self.historical_delivery_warning = False
        self.spool_disabled = False
        self.worker = self.spool_worker = self.retention_worker = None
        self._disk_executor = self._db_executor = None
        self.directory = Path(directory or os.environ['VOICE_AGENT_EVENT_DIR']) if directory or os.getenv('VOICE_AGENT_EVENT_DIR') else None
        if self.directory:
            self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            self.directory.chmod(0o700)
            self.delivery_gap = (self.directory / 'monitoring-gap').exists()
            self.legacy_marker = (self.directory / 'monitoring-degraded').exists()
            self.historical_delivery_warning = (self.directory / 'monitoring-degraded.history').exists()
        self.pending, self.ready = {}, {}
        self.pending_bytes = 0
        self.dropped = self.retries = 0
        self.quarantine_lock = threading.Lock()
        self.last_write = None

    def _prune_rejected(self):
        with self.quarantine_lock:
            return self._read_rejected()

    def _read_rejected(self):
        cutoff = (datetime.now(timezone.utc) - timedelta(days=retention_days())).timestamp()
        paths = sorted(self.directory.glob('*.rejected'), key=lambda path: path.lstat().st_mtime, reverse=True)
        runs = set()
        for index, path in enumerate(paths):
            if (index >= MAX_REJECTED or path.lstat().st_mtime < cutoff
                    or path.is_symlink() or path.stat().st_size > 36):
                path.unlink(missing_ok=True)
            else:
                try:
                    run = path.read_text()
                    runs.add(str(uuid.UUID(run)) if run else '')
                except (ValueError, UnicodeError):
                    pass
        return runs

    def _quarantine(self, path, event):
        # Store only a run reference. Malformed payloads can contain private data.
        run = event.get('run_id') if isinstance(event, dict) else None
        try:
            run = str(uuid.UUID(str(run)))
        except ValueError:
            run = ''
        marker = self.directory / (str(uuid.uuid4()) + '.rejected')
        with marker.open('x') as stream:
            stream.write(run)
            stream.flush()
            os.fsync(stream.fileno())
        path.unlink(missing_ok=True)
        self._prune_rejected()
        return run

    async def start(self):
        self._disk_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='voice-agent-spool')
        if self.directory:
            # Files are bounded independently of in-memory replay, including stale files.
            def load():
                loaded, bad = [], False
                gaps = self._prune_rejected()
                paths = sorted(self.directory.glob('*.json'))
                if len(paths) > MAX_PENDING:
                    bad = True
                cutoff = datetime.now(timezone.utc) - timedelta(days=retention_days())
                for path in paths:
                    event = None
                    try:
                        if path.is_symlink() or path.stat().st_size > 4096:
                            raise ValueError('invalid_outbox_event')
                        event = json.loads(path.read_text())
                        validate_event(event)
                        if event['event_id'] != path.stem:
                            raise ValueError('invalid_outbox_event')
                        if datetime.fromisoformat(event['occurred_at']) < cutoff:
                            path.unlink()
                            continue
                        if len(loaded) >= MAX_PENDING - MAX_REJECTED:
                            raise ValueError('spool_capacity_exceeded')
                        loaded.append(event)
                    except (ValueError, TypeError, KeyError, AttributeError, OverflowError, RecursionError):
                        bad = True
                        gaps.add(self._quarantine(path, event))
                return loaded, bad, gaps
            try:
                loaded, bad, gaps = await asyncio.get_running_loop().run_in_executor(self._disk_executor, load)
            except BaseException:
                self._disk_executor.shutdown(wait=False, cancel_futures=True)
                self._disk_executor = None
                raise
            self.delivery_gap |= bad or bool(gaps)
            if self.delivery_gap:
                await asyncio.get_running_loop().run_in_executor(self._disk_executor, self._persist_marker)
            if loaded:
                self.failed_checks.add('replay')
            for event in sorted(loaded, key=lambda item: item['occurred_at']):
                if event['event_id'] not in self.pending:
                    self._enqueue(event)
            for run_id in gaps - {''}:
                self.emit(run_id, 'trace_gap')
            self.retention_worker = asyncio.create_task(self._expire_quarantine())
        # The durable spool must keep accepting events while MariaDB is slow.
        self._db_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='voice-agent-monitoring-db')
        self.spool_worker = asyncio.create_task(self._spool())
        self.worker = asyncio.create_task(self._write())

    async def _expire_quarantine(self):
        loop = asyncio.get_running_loop()
        while True:
            await asyncio.sleep(3600)
            try:
                await loop.run_in_executor(self._disk_executor, self._prune_rejected)
            except OSError:
                self.failed_checks.add('quarantine')
            else:
                self.failed_checks.discard('quarantine')

    @property
    def degraded(self):
        return self.delivery_gap or self.spool_disabled or self.legacy_marker or bool(self.failed_checks)

    def mark_gap(self, run_id=None):
        trace = self.traces.get(run_id)
        if trace is not None:
            trace.partial = True
        if not self.delivery_gap:
            self.delivery_gap = True
            if self.directory and self._disk_executor:
                self._disk_executor.submit(self._persist_marker)

    async def archive_legacy_marker(self):
        # Older releases used one empty marker for both outages and lost events.
        # Keep the evidence, and retire the active warning after successful checks and replay.
        if self.legacy_marker and not self.failed_checks and not self.pending and not self.spool_disabled:
            marker = self.directory / 'monitoring-degraded'
            try:
                await asyncio.get_running_loop().run_in_executor(
                    self._disk_executor, marker.replace, self.directory / 'monitoring-degraded.history')
            except FileNotFoundError:
                pass
            except OSError:
                return
            self.historical_delivery_warning = True
            self.legacy_marker = False

    def _enqueue(self, event):
        ident = event['event_id']
        self.pending[ident] = event
        self.pending_bytes += len(json.dumps(event).encode())
        self.ready[ident] = asyncio.Event()
        self.spool_queue.put_nowait(event)
        self.queue.put_nowait(event)

    def emit(self, run_id, kind, *, outcome=None, error=None, key=None, tool_id=None, destination_id=None, result_count=None, **details):
        event_id = str(uuid.uuid5(uuid.UUID(run_id), key or kind))
        if event_id in self.pending:
            return True
        event = {'event_id': event_id, 'run_id': run_id, 'event_type': kind, 'outcome': outcome,
                 'error_code': safe_error(error) if error is not None else None,
                 'tool_id': tool_id if tool_id in TOOLS else None, 'destination_id': destination_id,
                 'occurred_at': datetime.now(timezone.utc).isoformat(), 'monitoring_version': 2}
        if result_count is not None:
            event['result_count'] = result_count
        event.update(details)
        try:
            validate_event(event)
        except (ValueError, TypeError, KeyError, AttributeError):
            self.dropped += 1
            self.mark_gap(run_id)
            return False
        terminal = outcome is not None or kind in ('trace_gap', 'usage_snapshot')
        disk_reserve = MAX_REJECTED if self.directory else 0
        if (len(self.pending) >= MAX_PENDING - disk_reserve - (0 if terminal else RESERVED)
                or self.pending_bytes + len(json.dumps(event).encode()) + disk_reserve * 36 > MAX_BYTES or self.queue.full()):
            self.dropped += 1
            self.mark_gap(run_id)
            return False
        self._enqueue(event)
        return True

    def _persist(self, event):
        if not self.directory or self.spool_disabled:
            return
        path = self.directory / (event['event_id'] + '.json')
        if path.exists():
            return
        temporary = path.with_suffix('.tmp')
        try:
            with temporary.open('w', encoding='utf-8') as stream:
                os.chmod(temporary, 0o600)
                json.dump(event, stream, separators=(',', ':'))
                stream.flush()
                os.fsync(stream.fileno())
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)

    async def _spool(self):
        loop = asyncio.get_running_loop()
        while True:
            event = await self.spool_queue.get()
            try:
                await loop.run_in_executor(self._disk_executor, self._persist, event)
            except Exception:
                self.spool_disabled = True
            finally:
                self.ready[event['event_id']].set()
                self.spool_queue.task_done()

    async def _write(self):
        loop = asyncio.get_running_loop()
        while True:
            event = await self.queue.get()
            try:
                await self.ready[event['event_id']].wait()
                while True:
                    try:
                        await loop.run_in_executor(self._db_executor, self.storage.event, event)
                    except (ValueError, DatabaseError) as error:
                        # Retry dependency/schema errors; reject only per-event failures.
                        if isinstance(error, DatabaseError) and error.errno not in (
                                1048, 1264, 1265, 1292, 1366, 1406, 1452, 1644, 3819, 4025):
                            self.retries += 1
                            self.failed_checks.add('replay')
                            await asyncio.sleep(1)
                            continue
                        self.dropped += 1
                        self.mark_gap(event['run_id'])
                        if self.directory:
                            try:
                                await loop.run_in_executor(self._disk_executor, self._quarantine,
                                                           self.directory / (event['event_id'] + '.json'), event)
                            except OSError:
                                self.spool_disabled = True
                        if event['event_type'] != 'trace_gap':
                            self.emit(event['run_id'], 'trace_gap')
                    except Exception:
                        self.retries += 1
                        self.failed_checks.add('replay')
                        await asyncio.sleep(1)
                        continue
                    else:
                        self.last_write = datetime.now(timezone.utc).isoformat()
                        if self.directory:
                            try:
                                path = self.directory / (event['event_id'] + '.json')
                                await loop.run_in_executor(self._disk_executor, partial(path.unlink, missing_ok=True))
                            except OSError:
                                self.spool_disabled = True
                    self.pending.pop(event['event_id'], None)
                    self.ready.pop(event['event_id'], None)
                    if not self.pending:
                        self.failed_checks.discard('replay')
                    self.pending_bytes -= len(json.dumps(event).encode())
                    break
            finally:
                self.queue.task_done()

    def health(self):
        now = datetime.now(timezone.utc)
        oldest = min((datetime.fromisoformat(e['occurred_at']) for e in self.pending.values()), default=now)
        return {'degraded': self.degraded, 'confirmed_delivery_gap': self.delivery_gap,
                'historical_delivery_warning': self.historical_delivery_warning,
                'spool_writable': not self.spool_disabled, 'queue_depth': len(self.pending), 'pending_bytes': self.pending_bytes,
                'oldest_pending_seconds': max(0, int((now-oldest).total_seconds())),
                'dropped': self.dropped, 'retries': self.retries, 'last_write_at': self.last_write}

    async def stop(self):
        try:
            try:
                await asyncio.wait_for(self.queue.join(), timeout=5)
            except TimeoutError:
                # Events already on disk will be replayed by the next runtime.
                if not self.directory or self.spool_disabled or any(not item.is_set() for item in self.ready.values()):
                    self.mark_gap()
            if self.directory and self.delivery_gap and self._disk_executor:
                try:
                    loop = asyncio.get_running_loop()
                    await asyncio.wait_for(loop.run_in_executor(self._disk_executor, self._persist_marker), 1)
                except (TimeoutError, OSError):
                    pass
        finally:
            workers = [task for task in (self.worker, self.spool_worker, self.retention_worker) if task]
            for task in workers:
                task.cancel()
            try:
                await asyncio.gather(*workers, return_exceptions=True)
            finally:
                for executor in (self._disk_executor, self._db_executor):
                    if executor:
                        executor.shutdown(wait=False, cancel_futures=True)
                self._disk_executor = self._db_executor = None

    def _persist_marker(self):
        try:
            descriptor = os.open(self.directory / 'monitoring-gap', os.O_WRONLY | os.O_CREAT, 0o600)
            os.close(descriptor)
        except OSError:
            logging.getLogger(__name__).warning('Failed to persist monitoring delivery gap')
