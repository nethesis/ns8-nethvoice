import asyncio
from unittest.mock import AsyncMock, Mock

import aiohttp
import pytest

from asterisk_bridge import AriError, AsteriskBridge


@pytest.mark.asyncio
async def test_start_connector_ignores_concurrent_duplicate_start():
    bridge = AsteriskBridge(
        url="http://ari.local",
        app="satellite",
        username="user",
        password="pass",
        mqtt_client=AsyncMock(),
        rtp_server=AsyncMock(),
    )

    start_gate = asyncio.Event()
    connector = AsyncMock()
    async def start():
        await start_gate.wait()

    connector.start = AsyncMock(side_effect=start)

    bridge.channels["chan-1"] = {
        "connector_started": False,
        "connector_starting": False,
        "rtp_stream_in": object(),
        "rtp_stream_out": object(),
        "call_elapsed_at_start": 0,
        "connector": connector,
    }

    first = asyncio.create_task(bridge._start_connector("chan-1"))
    await asyncio.sleep(0)
    second = asyncio.create_task(bridge._start_connector("chan-1"))
    await asyncio.sleep(0)

    start_gate.set()
    await asyncio.gather(first, second)

    connector.start.assert_awaited_once()
    assert bridge.channels["chan-1"]["connector_started"] is True


@pytest.mark.asyncio
async def test_disconnect_cancels_reconnect_and_connector_start_then_closes_owned_resources():
    bridge = AsteriskBridge('http://ari.local', 'satellite', 'user', 'pass',
                            AsyncMock(), AsyncMock())
    bridge.session, bridge.ws = AsyncMock(), AsyncMock()
    starting = asyncio.Event()
    connector = AsyncMock()

    async def start():
        starting.set()
        await asyncio.Event().wait()

    connector.start.side_effect = start
    sweeping = asyncio.Event()
    sweep_stopped = asyncio.Event()

    async def sweep():
        try:
            sweeping.set()
            await asyncio.Event().wait()
        finally:
            sweep_stopped.set()

    async def close_session():
        assert sweep_stopped.is_set()

    bridge.sweep_task = asyncio.create_task(sweep())
    bridge.session.close.side_effect = close_session
    bridge.channels['transcription-channel'] = {
        'rtp_stream_in': object(), 'rtp_stream_out': object(),
        'call_elapsed_at_start': 0, 'connector': connector}
    bridge._event_task = asyncio.create_task(bridge._reconnect())
    bridge._schedule_connector('transcription-channel')
    await asyncio.wait_for(starting.wait(), 1)
    await asyncio.wait_for(sweeping.wait(), 1)
    event_task = bridge._event_task
    await bridge.disconnect()
    assert event_task.done()
    assert bridge.sweep_task is None
    assert not bridge._connector_tasks
    assert not bridge.channels
    connector.close.assert_awaited_once()
    bridge.ws.close.assert_awaited_once()
    bridge.session.close.assert_awaited_once()


@pytest.mark.asyncio
async def test_cleanup_removes_only_transcription_media_and_is_idempotent():
    bridge = AsteriskBridge('http://ari.local', 'satellite', 'user', 'pass',
                            AsyncMock(), AsyncMock())
    bridge._ari_request = AsyncMock()
    bridge.channels['original-caller'] = {
        'snoop_channel_in': 'owned-snoop', 'external_media_channel_out': 'owned-media',
        'bridge_in': 'owned-bridge'}
    await asyncio.gather(bridge.close_channel('original-caller'),
                         bridge.close_channel('original-caller'))
    assert not bridge.channels
    deleted = {call.args[1] for call in bridge._ari_request.await_args_list}
    assert deleted == {'/channels/owned-snoop', '/channels/owned-media', '/bridges/owned-bridge'}


@pytest.mark.asyncio
@pytest.mark.parametrize("source", ["ari", "mqtt"])
async def test_disconnect_drains_transcription_cleanup(source):
    bridge = AsteriskBridge('http://ari.local', 'satellite', 'user', 'pass', AsyncMock(), AsyncMock())
    bridge.session = AsyncMock()
    bridge._ari_request = AsyncMock()
    closing = asyncio.Event()
    finalize = asyncio.Event()

    async def close():
        closing.set()
        await finalize.wait()
        await bridge.mqtt_client.publish("final", "transcript")

    connector = AsyncMock()
    connector.close.side_effect = close
    bridge.channels['caller'] = {
        'snoop_channel_in': 'snoop', 'bridge_in': 'bridge', 'connector': connector,
    }
    if source == "ari":
        owner = asyncio.create_task(bridge._handle_ari_event({
            'type': 'ChannelLeftBridge', 'channel': {'id': 'snoop'}}))
        bridge._event_task = owner
    else:
        owner = asyncio.create_task(bridge.stop_transcription('caller'))
    await asyncio.wait_for(closing.wait(), 1)
    if source == "mqtt":
        owner.cancel()

    async def close_session():
        bridge.mqtt_client.publish.assert_awaited_once_with("final", "transcript")

    bridge.session.close.side_effect = close_session
    shutdown = asyncio.create_task(bridge.disconnect())
    try:
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(owner, 1)
        bridge.session.close.assert_not_awaited()
    finally:
        finalize.set()
        await asyncio.wait_for(shutdown, 1)
    assert [call.args for call in bridge._ari_request.await_args_list] == [
        ('DELETE', '/bridges/bridge'), ('DELETE', '/channels/snoop')]
    connector.close.assert_awaited_once()
    bridge.session.close.assert_awaited_once()


def _bridge():
    return AsteriskBridge(
        url="http://ari.local",
        app="satellite",
        username="user",
        password="pass",
        mqtt_client=AsyncMock(),
        rtp_server=Mock(),
    )


def _requests(bridge):
    return [c.args[:2] for c in bridge._ari_request.await_args_list]


@pytest.mark.asyncio
async def test_shutdown_drains_release_interrupted_by_event_cancellation():
    bridge = _bridge()
    bridge.session = AsyncMock()
    closing = asyncio.Event()
    drained = asyncio.Event()

    async def close_connector():
        closing.set()
        await drained.wait()

    connector = AsyncMock()
    connector.close.side_effect = close_connector
    bridge.channels['chan-1'] = {'waiting': True, 'connector': connector,
                                 'snoop_channel_in': 'snoop-in-chan-1'}
    bridge._ari_request = _asterisk(('chan-1', 'snoop-in-chan-1'))
    bridge._event_task = asyncio.create_task(bridge._release_call('chan-1'))
    await asyncio.wait_for(closing.wait(), 1)

    await bridge.sweep_orphans()
    assert {method for method, _ in _requests(bridge)} == {'GET'}
    shutdown = asyncio.create_task(bridge.disconnect())
    try:
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(bridge._event_task, 1)
        bridge.session.close.assert_not_awaited()
    finally:
        drained.set()
        await asyncio.wait_for(shutdown, 1)
    assert _requests(bridge)[-2:] == [
        ('DELETE', '/channels/snoop-in-chan-1'), ('POST', '/channels/chan-1/continue')]
    bridge.session.close.assert_awaited_once()


@pytest.mark.asyncio
async def test_refused_admission_retries_continue_from_sweep(monkeypatch):
    bridge = _bridge()
    monkeypatch.setattr('asterisk_bridge.admit_work', lambda: None)
    bridge._ari_request = _asterisk(('chan-1',), continue_errors=[asyncio.TimeoutError()])
    await bridge._handle_ari_event({'type': 'StasisStart', 'channel': {'id': 'chan-1'}})

    assert not bridge.channels
    assert bridge.pending_continues['chan-1'].failed
    await bridge.sweep_orphans()
    assert _requests(bridge).count(('POST', '/channels/chan-1/continue')) == 2
    assert not bridge.pending_continues


@pytest.mark.asyncio
async def test_reentered_channel_leaves_stasis_while_old_helpers_are_closing(monkeypatch):
    bridge = _bridge()
    admit = Mock()
    monkeypatch.setattr('asterisk_bridge.admit_work', admit)
    closing = asyncio.Event()
    drained = asyncio.Event()

    async def close_connector():
        closing.set()
        await drained.wait()

    connector = AsyncMock()
    connector.close.side_effect = close_connector
    bridge.channels['chan-1'] = {'waiting': True, 'connector': connector,
                                 'snoop_channel_in': 'snoop-in-chan-1'}
    bridge._ari_request = _asterisk(('chan-1', 'snoop-in-chan-1'))
    release = asyncio.create_task(bridge._release_call('chan-1'))
    try:
        await asyncio.wait_for(closing.wait(), 1)
        await bridge._handle_ari_event({'type': 'StasisStart', 'channel': {'id': 'chan-1'}})
        admit.assert_not_called()
        assert _requests(bridge) == [('POST', '/channels/chan-1/continue')]
    finally:
        drained.set()
        await asyncio.wait_for(release, 1)
    assert not bridge.channels
    assert _requests(bridge)[-1] == ('DELETE', '/channels/snoop-in-chan-1')


@pytest.mark.asyncio
@pytest.mark.parametrize("channel_id", ["ext-media-in-1795684039.6972", "snoop-out-1795684039.6972"])
async def test_helper_channel_without_call_is_hung_up(channel_id):
    bridge = _bridge()
    bridge._ari_request = AsyncMock(return_value=None)

    await bridge._handle_ari_event({"type": "StasisStart", "channel": {"id": channel_id}})

    assert _requests(bridge) == [("DELETE", f"/channels/{channel_id}")]


@pytest.mark.asyncio
async def test_setup_failure_cleans_up_and_continues_call():
    bridge = _bridge()
    bridge.channels["chan-1"] = {
        "waiting": True,
        "snoop_channel_in": "snoop-in-chan-1",
        "external_media_channel_in": "ext-media-in-chan-1",
    }

    async def ari(method, endpoint, params=None, json_data=None):
        if endpoint.endswith("/addChannel"):
            raise Exception("ARI request failed: 422")
        return {"id": "bridge-in-chan-1"}

    bridge._ari_request = AsyncMock(side_effect=ari)

    await bridge._handle_ari_event({"type": "StasisStart", "channel": {"id": "ext-media-in-chan-1"}})

    assert "chan-1" not in bridge.channels
    assert ("DELETE", "/bridges/bridge-in-chan-1") in _requests(bridge)
    assert ("DELETE", "/channels/ext-media-in-chan-1") in _requests(bridge)
    assert _requests(bridge)[-1] == ("POST", "/channels/chan-1/continue")


@pytest.mark.asyncio
async def test_helper_channel_destroyed_closes_call():
    bridge = _bridge()
    bridge._ari_request = AsyncMock(return_value=None)
    bridge.channels["chan-1"] = {
        "snoop_channel_in": "snoop-in-chan-1",
        "external_media_channel_in": "ext-media-in-chan-1",
        "bridge_in": "bridge-in-chan-1",
    }

    await bridge._handle_ari_event({"type": "ChannelDestroyed", "channel": {"id": "snoop-in-chan-1"}})

    assert "chan-1" not in bridge.channels
    assert _requests(bridge) == [
        ("DELETE", "/bridges/bridge-in-chan-1"),
        ("DELETE", "/channels/ext-media-in-chan-1"),
        ("DELETE", "/channels/snoop-in-chan-1"),
    ]


@pytest.mark.asyncio
async def test_event_error_does_not_stop_event_loop():
    bridge = _bridge()
    bridge.is_shutting_down = True
    bridge._handle_ari_event = AsyncMock(side_effect=[KeyError("boom"), None])

    class WS:
        async def __aiter__(self):
            for _ in range(2):
                yield Mock(type=aiohttp.WSMsgType.TEXT, data="{}")

    bridge.ws = WS()
    await bridge._process_ari_events()

    assert bridge._handle_ari_event.await_count == 2


@pytest.mark.asyncio
async def test_sweep_removes_orphans_and_keeps_active_calls():
    bridge = _bridge()
    bridge.channels["live"] = {}
    bridge.channels["gone"] = {"external_media_channel_in": "ext-media-in-gone"}

    async def ari(method, endpoint, params=None, json_data=None):
        if (method, endpoint) == ("GET", "/channels"):
            return [{"id": i} for i in (
                "live", "snoop-in-live", "ext-media-in-live",
                "ext-media-in-old", "snoop-out-old", "1795684039.1",
            )]
        if (method, endpoint) == ("GET", "/bridges"):
            return [{"id": "bridge-in-live"}, {"id": "bridge-out-old"}, {"id": "other"}]
        return None

    bridge._ari_request = AsyncMock(side_effect=ari)

    await bridge.sweep_orphans()

    assert {r[1] for r in _requests(bridge) if r[0] == "DELETE"} == {
        "/channels/ext-media-in-old",
        "/channels/snoop-out-old",
        "/channels/ext-media-in-gone",
        "/bridges/bridge-out-old",
    }
    assert list(bridge.channels) == ["live"]


async def _start_call(bridge):
    """Set up call chan-1 up to the external media channel of the in direction."""
    async def ari(method, endpoint, params=None, json_data=None):
        if endpoint.endswith("/snoop"):
            return {"id": params["snoopId"]}
        if endpoint == "/channels/externalMedia":
            return {"id": params["channelId"], "channelvars": {"UNICASTRTP_LOCAL_PORT": "4000"}}
        return None

    bridge._ari_request = AsyncMock(side_effect=ari)
    bridge._get_channel_variable = AsyncMock(return_value=None)
    await bridge._handle_ari_event({"type": "StasisStart", "channel": {
        "id": "chan-1", "caller": {}, "connected": {}, "linkedid": "chan-1",
    }})
    await bridge._handle_ari_event({"type": "StasisStart", "channel": {"id": "snoop-in-chan-1"}})


@pytest.mark.asyncio
@pytest.mark.parametrize("event_type", ["ChannelDestroyed", "StasisEnd"])
async def test_helper_gone_during_setup_continues_call(event_type):
    bridge = _bridge()
    await _start_call(bridge)

    await bridge._handle_ari_event({"type": event_type, "channel": {"id": "snoop-out-chan-1"}})

    assert "chan-1" not in bridge.channels
    assert ("DELETE", "/channels/ext-media-in-chan-1") in _requests(bridge)
    assert _requests(bridge).count(("POST", "/channels/chan-1/continue")) == 1


@pytest.mark.asyncio
async def test_helper_destroyed_after_setup_does_not_continue_again():
    bridge = _bridge()
    bridge._ari_request = AsyncMock(return_value=None)
    bridge.channels["chan-1"] = {
        "waiting": False,
        "snoop_channel_in": "snoop-in-chan-1",
        "external_media_channel_in": "ext-media-in-chan-1",
    }

    await bridge._handle_ari_event({"type": "ChannelDestroyed", "channel": {"id": "ext-media-in-chan-1"}})
    await bridge._handle_ari_event({"type": "StasisEnd", "channel": {"id": "snoop-in-chan-1"}})

    assert "chan-1" not in bridge.channels
    assert _requests(bridge) == [
        ("DELETE", "/channels/ext-media-in-chan-1"),
        ("DELETE", "/channels/snoop-in-chan-1"),
    ]


async def _fail_continue(bridge, channel_id):
    """Leave a continue of channel_id to retry."""
    bridge._ari_request = AsyncMock(side_effect=asyncio.TimeoutError())
    await bridge._continue_channel(channel_id)


def _asterisk(channels, continue_errors=()):
    """ARI mock: Asterisk has these channels and no bridge. Continue requests
    raise the given errors in turn, then succeed."""
    continue_errors = list(continue_errors)

    async def ari(method, endpoint, params=None, json_data=None):
        if (method, endpoint) == ("GET", "/channels"):
            return [{"id": i} for i in channels]
        if (method, endpoint) == ("GET", "/bridges"):
            return []
        if endpoint.endswith("/continue") and continue_errors:
            raise continue_errors.pop(0)
        return None
    return AsyncMock(side_effect=ari)


SETUP_CHANNELS = ("chan-1", "snoop-in-chan-1", "ext-media-in-chan-1")


@pytest.mark.asyncio
async def test_sweep_releases_call_stuck_in_setup():
    bridge = _bridge()
    await _start_call(bridge)
    bridge._ari_request = _asterisk(SETUP_CHANNELS)

    await bridge.sweep_orphans()

    assert "chan-1" in bridge.channels
    assert ("POST", "/channels/chan-1/continue") not in _requests(bridge)

    await bridge.sweep_orphans()

    assert "chan-1" not in bridge.channels
    assert _requests(bridge).count(("POST", "/channels/chan-1/continue")) == 1
    assert ("DELETE", "/channels/snoop-in-chan-1") in _requests(bridge)
    assert ("DELETE", "/channels/ext-media-in-chan-1") in _requests(bridge)


@pytest.mark.asyncio
async def test_sweep_keeps_call_that_finished_setup():
    bridge = _bridge()
    bridge.channels["chan-1"] = {"waiting": False, "snoop_channel_in": "snoop-in-chan-1"}
    bridge._ari_request = _asterisk(SETUP_CHANNELS)

    await bridge.sweep_orphans()
    await bridge.sweep_orphans()

    assert "chan-1" in bridge.channels
    assert {r[0] for r in _requests(bridge)} == {"GET"}


@pytest.mark.asyncio
@pytest.mark.parametrize("error", [aiohttp.ClientConnectionError("refused"), asyncio.TimeoutError()])
async def test_failed_continue_is_retried_by_sweep(error):
    bridge = _bridge()
    await _start_call(bridge)
    bridge._ari_request = _asterisk(SETUP_CHANNELS, continue_errors=[error])

    await bridge._handle_ari_event({"type": "StasisEnd", "channel": {"id": "snoop-out-chan-1"}})

    assert "chan-1" not in bridge.channels
    assert set(bridge.pending_continues) == {"chan-1"}

    bridge._ari_request = _asterisk(SETUP_CHANNELS)
    await bridge.sweep_orphans()

    assert _requests(bridge).count(("POST", "/channels/chan-1/continue")) == 1
    assert set(bridge.pending_continues) == set()


@pytest.mark.asyncio
async def test_continue_refused_by_asterisk_is_not_retried():
    bridge = _bridge()
    await _start_call(bridge)
    bridge._ari_request = _asterisk(SETUP_CHANNELS, continue_errors=[AriError(404)])

    await bridge._handle_ari_event({"type": "StasisEnd", "channel": {"id": "snoop-out-chan-1"}})

    assert "chan-1" not in bridge.channels
    assert set(bridge.pending_continues) == set()


@pytest.mark.asyncio
async def test_continue_server_error_is_retried_by_sweep():
    bridge = _bridge()
    await _start_call(bridge)
    bridge._ari_request = _asterisk(SETUP_CHANNELS, continue_errors=[AriError(500)])

    await bridge._handle_ari_event({"type": "StasisEnd", "channel": {"id": "snoop-out-chan-1"}})

    assert "chan-1" not in bridge.channels
    assert set(bridge.pending_continues) == {"chan-1"}

    await bridge.sweep_orphans()

    assert _requests(bridge).count(("POST", "/channels/chan-1/continue")) == 2
    assert set(bridge.pending_continues) == set()


@pytest.mark.asyncio
async def test_sweep_drops_pending_continue_of_channel_gone():
    bridge = _bridge()
    await _fail_continue(bridge, "chan-1")
    bridge._ari_request = _asterisk(("1795684039.1",))

    await bridge.sweep_orphans()

    assert ("POST", "/channels/chan-1/continue") not in _requests(bridge)
    assert set(bridge.pending_continues) == set()


@pytest.mark.asyncio
async def test_stasis_end_of_original_drops_pending_continue():
    bridge = _bridge()
    await _start_call(bridge)
    # Asterisk processed the continue, but the answer timed out
    bridge._ari_request = _asterisk(SETUP_CHANNELS, continue_errors=[asyncio.TimeoutError()])

    await bridge._handle_ari_event({"type": "StasisEnd", "channel": {"id": "snoop-out-chan-1"}})

    assert set(bridge.pending_continues) == {"chan-1"}

    await bridge._handle_ari_event({"type": "StasisEnd", "channel": {"id": "chan-1"}})

    assert set(bridge.pending_continues) == set()

    bridge._ari_request = _asterisk(("chan-1",))
    await bridge.sweep_orphans()

    assert ("POST", "/channels/chan-1/continue") not in _requests(bridge)


@pytest.mark.asyncio
async def test_sweep_skips_continue_of_channel_back_in_stasis():
    bridge = _bridge()
    await _fail_continue(bridge, "chan-1")
    asterisk = _asterisk(("chan-1",))

    async def ari(method, endpoint, params=None, json_data=None):
        if (method, endpoint) == ("GET", "/channels"):
            # The channel enters Stasis again while the sweep lists channels
            bridge.pending_continues.pop("chan-1", None)
        return await asterisk(method, endpoint, params, json_data)

    bridge._ari_request = AsyncMock(side_effect=ari)
    await bridge.sweep_orphans()

    assert ("POST", "/channels/chan-1/continue") not in _requests(bridge)


def _holding_asterisk(channels, sent, answer):
    """ARI mock: Asterisk has these channels and no bridge, and sets up
    calls. The first continue request sets sent and waits for answer."""
    async def ari(method, endpoint, params=None, json_data=None):
        if (method, endpoint) == ("GET", "/channels"):
            return [{"id": i} for i in channels]
        if (method, endpoint) == ("GET", "/bridges"):
            return []
        if endpoint.endswith("/snoop"):
            return {"id": params["snoopId"]}
        if endpoint == "/channels/externalMedia":
            return {"id": params["channelId"], "channelvars": {"UNICASTRTP_LOCAL_PORT": "4000"}}
        if endpoint.endswith("/continue") and not sent.is_set():
            sent.set()
            return await answer
        return None
    return AsyncMock(side_effect=ari)


@pytest.mark.asyncio
async def test_late_failure_of_old_continue_does_not_retry_new_call():
    bridge = _bridge()
    await _start_call(bridge)
    bridge._ari_request = _asterisk(SETUP_CHANNELS, continue_errors=[asyncio.TimeoutError()])
    await bridge._handle_ari_event({"type": "StasisEnd", "channel": {"id": "snoop-out-chan-1"}})
    assert set(bridge.pending_continues) == {"chan-1"}

    sent, answer = asyncio.Event(), asyncio.get_running_loop().create_future()
    bridge._ari_request = _holding_asterisk(SETUP_CHANNELS, sent, answer)
    sweep = asyncio.create_task(bridge.sweep_orphans())
    await sent.wait()
    # Asterisk processed the retry: the channel left Stasis and entered it again
    await bridge._handle_ari_event({"type": "StasisEnd", "channel": {"id": "chan-1"}})
    await bridge._handle_ari_event({"type": "StasisStart", "channel": {
        "id": "chan-1", "caller": {}, "connected": {}, "linkedid": "chan-1",
    }})
    await bridge._handle_ari_event({"type": "StasisStart", "channel": {"id": "snoop-in-chan-1"}})
    # Then the answer to the retry timed out
    answer.set_exception(asyncio.TimeoutError())
    await sweep

    assert "chan-1" not in bridge.pending_continues
    assert bridge.channels["chan-1"]["waiting"]

    await bridge.sweep_orphans()

    assert _requests(bridge).count(("POST", "/channels/chan-1/continue")) == 1
    assert "chan-1" in bridge.channels


@pytest.mark.asyncio
async def test_sweep_does_not_repeat_continue_in_flight():
    bridge = _bridge()
    await _start_call(bridge)
    sent, answer = asyncio.Event(), asyncio.get_running_loop().create_future()
    bridge._ari_request = _holding_asterisk(SETUP_CHANNELS, sent, answer)
    release = asyncio.create_task(
        bridge._handle_ari_event({"type": "StasisEnd", "channel": {"id": "snoop-out-chan-1"}})
    )
    await sent.wait()

    await bridge.sweep_orphans()
    answer.set_result(None)
    await release

    assert _requests(bridge).count(("POST", "/channels/chan-1/continue")) == 1
    assert set(bridge.pending_continues) == set()
