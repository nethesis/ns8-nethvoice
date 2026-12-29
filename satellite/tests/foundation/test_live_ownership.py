import asyncio
import copy
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from test_agent_models import snapshot
from test_runtime import fixtures, admit
from voice_agent.tools import DEFINITIONS


def live_runtime():
    runtime, storage, controller, _ = fixtures()
    storage.snapshot.return_value = snapshot('gpt-live-1')
    storage.tools.return_value = copy.deepcopy(DEFINITIONS)
    return runtime, storage, controller


@pytest.mark.asyncio
async def test_zero_bridge_capacity_records_overload_before_native_fallback(monkeypatch):
    runtime, storage, controller = live_runtime()
    monkeypatch.setenv('VOICE_AGENT_LIVE_WS_MAX_CALLS', '0')
    await runtime.admit({'id': 'test', 'caller': {'number': '203', 'name': 'Alice Example'},
                         'dialplan': {'context': 'voice-agent-basic_voice'}}, 'basic_voice')
    storage.admit.assert_called_once()
    assert storage.admit.call_args.kwargs == {'capacity_fallback': True}
    assert storage.admit.call_args.args[0].caller_name == 'Alice Example'
    runtime.adapter_factory.assert_not_called()
    controller.create_media_channel.assert_not_awaited()
    controller.set_variable.assert_any_await('test', 'VOICE_AGENT_CAPACITY_EXCEEDED', '1')
    controller.continue_channel.assert_awaited_once_with('test')


@pytest.mark.asyncio
async def test_skipped_playback_updates_activity_without_failing_the_call():
    runtime, storage, controller = live_runtime()
    runtime.converse = AsyncMock()
    call = await admit(runtime)
    bridge = SimpleNamespace(stopped=False, output_skipped_frames=1, input_real_frames=1,
                             input_silence_frames=0, max_input_gap_ms=20, max_real_input_gap_ms=20)

    async def stop():
        bridge.stopped = True

    bridge.stop = stop
    call.audio_bridge = bridge
    await runtime.quiesce_media(call)
    await runtime.quiesce_media(call)
    warnings = [event for event in runtime.monitoring.pending.values()
                if event['event_type'] == 'provider_warning']
    assert [event['provider_code'] for event in warnings] == ['media_output_degraded']
    assert not call.terminal
    await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_late_media_stasis_for_a_terminal_call_is_hung_up():
    runtime, storage, controller = live_runtime()
    runtime.converse = AsyncMock()
    call = await admit(runtime)
    call.terminal = True
    await runtime.event({'type': 'StasisStart', 'args': ['media', call.session_id],
                         'channel': {'id': call.leg_id}})
    controller.hangup.assert_awaited_once_with(call.leg_id)
    assert not call.provider_answered.is_set()
    call.terminal = False
    await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_cancelled_media_creation_is_reaped_after_its_ari_commit():
    runtime, storage, controller = live_runtime()
    runtime.converse = AsyncMock()
    call = await admit(runtime)
    entered, commit = asyncio.Event(), asyncio.Event()
    history = []
    async def create():
        entered.set()
        await commit.wait()
        history.append('created')
    async def cleanup():
        history.append('cleaned')
    task = asyncio.create_task(runtime.owned_resource(call, create(), cleanup))
    await entered.wait()
    call.terminal = True
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert not history
    commit.set()
    async with asyncio.timeout(1):
        while history != ['created', 'cleaned']:
            await asyncio.sleep(.01)
    assert history == ['created', 'cleaned']
    call.terminal = False
    await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_recovery_requires_database_and_channel_markers():
    runtime, storage, controller = live_runtime()
    storage.media_ownership.return_value = {'owned': 'session-owned', 'foreign': 'session-foreign'}
    controller.list_channels.return_value = [{'id': 'owned'}, {'id': 'foreign'}, {'id': 'transcription'}]
    async def variable(cid, name):
        if cid == 'owned': return 'session-owned' if name == 'AGENT_SESSION_ID' else 'live_ws'
        return 'untrusted'
    controller.get_variable.side_effect = variable
    await runtime.event({'type': 'AgentAriConnected'})
    controller.hangup.assert_awaited_once_with('owned')


@pytest.mark.asyncio
async def test_ambiguous_ari_timeout_cleans_the_owned_resource():
    runtime, storage, controller = live_runtime()
    runtime.converse = AsyncMock()
    call = await admit(runtime)
    history = []
    async def create():
        history.append('committed')
        raise asyncio.TimeoutError
    async def cleanup():
        history.append('cleaned')
    with pytest.raises(asyncio.TimeoutError):
        await runtime.owned_resource(call, create(), cleanup)
    assert history == ['committed', 'cleaned']
    await runtime.finish(call, 'completed')

@pytest.mark.asyncio
async def test_default_capacity_includes_child_calls_and_pending_admissions(monkeypatch):
    from types import SimpleNamespace
    monkeypatch.delenv('VOICE_AGENT_LIVE_WS_MAX_CALLS', raising=False)
    runtime, _, _ = live_runtime()
    runtime.calls['private-leg'] = SimpleNamespace(binding={'adapter': 'live_ws'})
    assert runtime.capacity_available('live_ws')
    runtime.reserved_adapters['incoming'] = 'live_ws'
    assert not runtime.capacity_available('live_ws')
    assert runtime.capacity_available('realtime')
    runtime.reserved_adapters.update({str(i): 'realtime' for i in range(30)})
    assert not runtime.capacity_available('chat')
