#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

"""Port allocation invariants of the video gateway (MediaMTX).

The ICE UDP port must never change the size of UDP_PORTS_RANGE: a different
size makes update-module.d/20allocate_ports move every RTP/SIP port of the
instance. These tests run the real scripts against a fake ns8-core port
allocator with the same semantics as node/ports_manager.py.
"""

import json
import os
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

from event_test_utils import load_script

ROOT = Path(__file__).resolve().parents[2] / "imageroot"
sys.path.insert(0, str(ROOT / "pypkg"))

import video_gateway  # noqa: E402
import voice_preview  # noqa: E402

MODULE = "nethvoice1"
TCP_DEMAND = 54


class FakePorts:
    """In-memory copy of ns8-core node/ports_manager.allocate_ports()."""

    def __init__(self):
        self.rows = {"tcp": [], "udp": []}
        self.calls = []

    def allocate(self, count, protocol, keep_existing=False, module=MODULE):
        self.calls.append((count, protocol, keep_existing))
        if protocol == "tcp" and keep_existing and len(self.ports("tcp", module)) + count > TCP_DEMAND:
            raise RuntimeError("max_ports_exceeded")
        rows = self.rows[protocol]
        if not keep_existing:
            rows[:] = [row for row in rows if row[2] != module]
        start = 20000
        while any(s <= port <= e for s, e, _ in rows for port in range(start, start + count)):
            start = max(e for s, e, _ in rows if any(s <= p <= e for p in range(start, start + count))) + 1
        rows.append((start, start + count - 1, module))
        rows.sort()
        return (start, start + count - 1)

    def ports(self, protocol, module=MODULE):
        return [port for s, e, m in self.rows[protocol] if m == module for port in range(s, e + 1)]


class VideoGatewayPortsTest(unittest.TestCase):
    def setUp(self):
        self.ports = FakePorts()
        self.env = {}
        self.firewall = []
        self.agent = types.ModuleType("agent")
        self.agent.tasks = types.ModuleType("agent.tasks")
        self.agent.allocate_ports = mock.Mock(side_effect=self.ports.allocate)
        self.agent.set_env = lambda key, value: self.env.update({key: str(value)})
        self.agent.mset_env = self.env.update
        self.agent.unset_env = lambda key: self.env.pop(key, None)
        self.agent.read_envfile = lambda _name: dict(self.env)
        self.agent.write_envfile = mock.Mock()
        self.agent.add_public_service = mock.Mock(side_effect=lambda name, ports, replace_ports=False: self.firewall.append((ports, replace_ports)) or True)
        self.agent.SD_WARNING = self.agent.SD_INFO = self.agent.SD_ERR = ""

    def run_script(self, path, extra_env=None):
        environ = {"NODE_ID": "1", "MODULE_ID": MODULE}
        environ.update(self.env)
        environ.update(extra_env or {})
        with mock.patch.dict(os.environ, environ, clear=False), mock.patch("sys.stderr"):
            try:
                load_script("video_gateway_script", ROOT / path, {
                    "agent": self.agent, "agent.tasks": self.agent.tasks, "video_gateway": video_gateway,
                })
            except SystemExit as ex:
                self.assertIn(ex.code, (0, None))

    def install(self):
        """create-module/05setenvs on a new instance: ns8-core allocated the
        label demands (54 TCP, 3000 UDP) before the action runs."""
        tcp = self.ports.allocate(TCP_DEMAND, "tcp")
        udp = self.ports.allocate(3000, "udp")
        self.ports.calls.clear()
        self.run_script("actions/create-module/05setenvs", {
            "TCP_PORTS_RANGE": f"{tcp[0]}-{tcp[1]}",
            "UDP_PORTS_RANGE": f"{udp[0]}-{udp[1]}",
        })
        # ns8-core sets these at install time
        self.env["TCP_PORTS_RANGE"] = f"{tcp[0]}-{tcp[1]}"
        self.env.setdefault("UDP_PORTS_RANGE", f"{udp[0]}-{udp[1]}")

    def existing_18_instance(self, tcp_count=43):
        """An instance installed by 1.8.x with its original TCP and UDP ranges."""
        tcp = self.ports.allocate(tcp_count, "tcp")
        udp = self.ports.allocate(1000, "udp")
        base = udp[0]
        self.env.update({
            "TCP_PORTS_RANGE": f"{tcp[0]}-{tcp[1]}",
            "UDP_PORTS_RANGE": f"{udp[0]}-{udp[1]}",
            "ASTERISK_RTPSTART": str(base), "ASTERISK_RTPEND": str(base + 398),
            "JANUS_SIP_RTPSTART": str(base + 399), "JANUS_SIP_RTPEND": str(base + 797),
            "JANUS_RTPSTART": str(base + 798), "JANUS_RTPEND": str(base + 996),
            "SATELLITE_RTP_PORT": str(base + 997), "ASTERISK_IAX_PORT": str(base + 998),
            "ASTERISK_SIP_UDP_PORT": str(base + 999), "ASTERISK_SIP_PORT": str(tcp[0] + 24),
            "NETHVOICE_MIDDLEWARE_PORT": str(tcp[0] + 34), "ASTERISK_WSS_PORT": str(tcp[0] + 33),
            "ASTERISK_RECORDING_SFTP_PORT": str(tcp[0] + 29), "ASTERISK_WS_PORT": str(tcp[0] + 30),
            "SATELLITE_MQTT_PORT": str(tcp[0] + 31), "SATELLITE_HTTP_PORT": str(tcp[0] + 32),
            "SATELLITE_PGSQL_PORT": str(tcp[0] + 35), "CHAT_C2S_PORT": str(tcp[0] + 38),
            "CHAT_HTTP_PORT": str(tcp[0] + 39), "CHAT_COMPONENT_PORT": str(tcp[0] + 40),
            "CHAT_GW_PORT": str(tcp[0] + 41),
        })
        used = {int(value) for value in self.env.values() if value.isdigit()}
        for port in range(tcp[0], tcp[1]):
            if port not in used:
                self.env[f"SERVICE_{port}_PORT"] = str(port)
        self.ports.calls.clear()

    def update(self):
        for name in ("20allocate_ports", "20allocate_video_gateway_ports"):
            self.run_script("update-module.d/" + name)

    def enable_agents(self):
        with mock.patch.dict(sys.modules, {"agent": self.agent}):
            voice_preview.allocate_agent_ports(self.env)

    def assert_gateway_ports(self):
        tcp = [int(self.env[name]) for name in video_gateway.TCP_PORT_VARS]
        udp = int(self.env[video_gateway.UDP_PORT_VAR])
        self.assertEqual(len(set(tcp)), 4)
        self.assertTrue(set(tcp) <= set(self.ports.ports("tcp")), "TCP ports are allocated to the module")
        self.assertIn(udp, self.ports.ports("udp"))
        start, end = (int(v) for v in self.env["UDP_PORTS_RANGE"].split("-"))
        self.assertEqual(end - start + 1, 1000, "UDP block size unchanged")
        self.assertFalse(start <= udp <= end, "ICE UDP port is outside UDP_PORTS_RANGE")

    def test_new_install(self):
        self.install()
        self.assert_gateway_ports()
        start = int(self.env["TCP_PORTS_RANGE"].split("-")[0])
        self.assertEqual([self.env[name] for name in video_gateway.TCP_PORT_VARS], [str(start + i) for i in range(42, 46)])
        self.assertEqual([self.env[name] for name in voice_preview.TCP_PORT_VARS], [str(start + i) for i in range(46, 49)])
        # The ICE port is allocated after the UDP block has been shrunk, and
        # without dropping it
        self.assertEqual(self.ports.calls, [(1000, "udp", False), (1, "udp", True)])
        # No other TCP port of 05setenvs uses the indexes of the gateway
        udp_vars = ("ASTERISK_RTP", "JANUS_RTP", "JANUS_SIP_RTP", "SATELLITE_RTP_PORT",
                    "ASTERISK_IAX_PORT", "ASTERISK_SIP_UDP_PORT", "MEDIAMTX_")
        other_tcp = {value for key, value in self.env.items()
                     if value.isdigit() and not key.startswith(udp_vars)}
        for name in video_gateway.TCP_PORT_VARS:
            self.assertNotIn(self.env[name], other_tcp, f"{name} collides with another TCP port")

    def test_new_install_then_update_is_a_noop(self):
        self.install()
        before = dict(self.env)
        rows = json.dumps(self.ports.rows)
        self.ports.calls.clear()
        self.update()
        self.assertEqual(self.ports.calls, [])
        self.assertEqual(json.dumps(self.ports.rows), rows)
        before_ports = {k: v for k, v in before.items() if "PORT" in k or "RTP" in k}
        self.assertEqual({k: v for k, v in self.env.items() if k in before_ports}, before_ports)

    def test_update_of_existing_instance_does_not_move_rtp_ports(self):
        self.existing_18_instance()
        rtp_before = {k: v for k, v in self.env.items() if k.startswith(("ASTERISK_", "JANUS_", "SATELLITE_RTP", "UDP_PORTS_RANGE"))}
        self.update()
        self.assert_gateway_ports()
        self.assertEqual({k: self.env[k] for k in rtp_before}, rtp_before)
        self.assertNotIn("PORTS_MIGRATION_REPORT", self.env)
        # Only single extra allocations, never a resize of an existing range
        self.assertEqual(self.ports.calls, [(3, "tcp", True), (1, "udp", True)])
        self.assertEqual(self.env[video_gateway.TCP_PORT_VARS[0]], self.env["TCP_PORTS_RANGE"].split("-")[1])
        # A second update allocates nothing
        self.ports.calls.clear()
        self.update()
        self.assertEqual(self.ports.calls, [])
        self.assertNotIn("PORTS_MIGRATION_REPORT", self.env)

    def test_agents_and_gateway_fit_pre_mediatmx_ranges(self):
        for count in range(43, 47):
            with self.subTest(tcp_count=count):
                self.env.clear()
                self.existing_18_instance(count)
                self.update()
                original_ports = dict(self.env)
                self.enable_agents()
                self.assert_gateway_ports()
                for name, port in original_ports.items():
                    self.assertEqual(self.env[name], port)
                agent_ports = [int(self.env[name]) for name in voice_preview.TCP_PORT_VARS]
                reused = min(3, count - 42)
                self.assertEqual(agent_ports[:reused], list(range(20042, 20042 + reused)))
                self.assertEqual(len(set(agent_ports)), 3)
                self.assertTrue(set(agent_ports) <= set(self.ports.ports("tcp")))
                gateway_ports = {int(self.env[name]) for name in video_gateway.TCP_PORT_VARS}
                self.assertTrue(gateway_ports.isdisjoint(agent_ports))
                calls = self.ports.calls.copy()
                self.update()
                self.enable_agents()
                self.assertEqual(self.ports.calls, calls)

    def test_legacy_chat_and_stale_ports_leave_upgrade_headroom(self):
        self.existing_18_instance(39)
        chat_start, _ = self.ports.allocate(4, "tcp", keep_existing=True)
        self.env.update(zip(("CHAT_C2S_PORT", "CHAT_HTTP_PORT", "CHAT_COMPONENT_PORT", "CHAT_GW_PORT"),
                            map(str, range(chat_start, chat_start + 4))))
        self.ports.allocate(2, "tcp", keep_existing=True)
        self.update()
        self.enable_agents()
        self.assert_gateway_ports()
        self.assertEqual(len(self.ports.ports("tcp")), 52)
        self.assertLess(len(self.ports.ports("tcp")), TCP_DEMAND)

    def test_agents_upgrade_keeps_main_gateway_slots(self):
        self.existing_18_instance(47)
        original_gateway = dict(zip(video_gateway.TCP_PORT_VARS, map(str, range(20042, 20046))))
        ice_udp = self.ports.allocate(1, "udp", keep_existing=True)[0]
        self.env.update(original_gateway, MEDIAMTX_ICE_UDP_PORT=str(ice_udp))
        self.ports.calls.clear()

        self.update()
        self.enable_agents()

        self.assertEqual({name: self.env[name] for name in original_gateway}, original_gateway)
        self.assertEqual([self.env[name] for name in voice_preview.TCP_PORT_VARS], ["20046", "20047", "20048"])
        self.assertEqual(self.ports.calls, [(2, "tcp", True)])

    def test_upgrade_keeps_existing_agents_and_gateway_slots(self):
        self.install()
        old_ports = dict(zip(voice_preview.TCP_PORT_VARS, map(str, range(20042, 20045))))
        old_ports.update(zip(video_gateway.TCP_PORT_VARS, map(str, range(20045, 20049))))
        self.env.update(old_ports)
        self.ports.calls.clear()

        self.update()
        self.enable_agents()

        self.assertEqual({name: self.env[name] for name in old_ports}, old_ports)
        self.assertEqual(self.ports.calls, [])

    def test_tcp_ports_can_overlap_the_udp_block(self):
        self.ports.allocate(956, "tcp", module="other")
        self.existing_18_instance(46)
        self.update()
        self.enable_agents()

        self.assertEqual(self.env["VOICE_AGENT_HTTP_PORT"], self.env["ASTERISK_IAX_PORT"])
        self.assertEqual(self.env["NETHVOICE_RECIPIENT_SERVICE_PORT"], self.env["ASTERISK_SIP_UDP_PORT"])

    def test_full_udp_migration_reallocates_the_ice_port(self):
        # A 1.7.10 instance with the 2003 ports block: 20allocate_ports moves
        # it, dropping every UDP row of the module, the ICE port included
        self.existing_18_instance()
        self.update()
        old_ice = self.env[video_gateway.UDP_PORT_VAR]
        start = int(self.env["UDP_PORTS_RANGE"].split("-")[0])
        self.ports.rows["udp"] = [r for r in self.ports.rows["udp"] if r[2] != MODULE]
        self.ports.rows["udp"].append((start, start + 2002, MODULE))
        self.ports.rows["udp"].append((int(old_ice), int(old_ice), MODULE))
        self.env["UDP_PORTS_RANGE"] = f"{start}-{start + 2002}"
        self.ports.calls.clear()
        self.update()
        self.assertEqual(self.ports.calls, [(1000, "udp", False), (1, "udp", True)])
        self.assert_gateway_ports()
        self.assertEqual(len([r for r in self.ports.rows["udp"] if r[2] == MODULE]), 2)

    def test_allocation_failure_does_not_block_the_update(self):
        self.existing_18_instance()
        self.agent.allocate_ports.side_effect = RuntimeError("Ports range max exceeded!")
        self.run_script("update-module.d/20allocate_video_gateway_ports")
        self.assertEqual(video_gateway.missing_port_vars(self.env), list(video_gateway.TCP_PORT_VARS[1:]) + [video_gateway.UDP_PORT_VAR])

    def test_reuses_unused_ports_of_the_instance_before_using_the_tcp_quota(self):
        tcp = self.ports.allocate(44, "tcp")
        udp = self.ports.allocate(1000, "udp")
        self.env.update({f"SERVICE_{index}_PORT": str(port) for index, port in enumerate(range(tcp[0], tcp[1]))})
        self.env.update({"TCP_PORTS_RANGE": f"{tcp[0]}-{tcp[1]}", "UDP_PORTS_RANGE": f"{udp[0]}-{udp[1]}"})
        real = self.ports.allocate

        def limited(count, protocol, keep_existing=False):
            if protocol == "tcp" and len(self.ports.ports("tcp")) + count > 47:
                raise RuntimeError(f"Cannot allocate {len(self.ports.ports('tcp')) + count} tcp ports to {MODULE}. Max allowed is 47.")
            return real(count, protocol, keep_existing)
        self.agent.allocate_ports.side_effect = limited
        self.ports.calls.clear()
        self.run_script("update-module.d/20allocate_video_gateway_ports")
        self.assertEqual(video_gateway.missing_port_vars(self.env), [])
        self.assertEqual(self.env[video_gateway.TCP_PORT_VARS[0]], str(tcp[1]))
        self.assertEqual([call.args[0] for call in self.agent.allocate_ports.call_args_list], [3, 1])
        self.assertEqual(self.ports.calls, [(3, "tcp", True), (1, "udp", True)])
        tcp_ports = [int(self.env[name]) for name in video_gateway.TCP_PORT_VARS]
        self.assertEqual(len(set(tcp_ports)), 4)
        self.assertTrue(set(tcp_ports) <= set(self.ports.ports("tcp")))
        self.assertEqual(len(self.ports.ports("tcp")), 47)

    def test_limit_failure_without_unused_ports_still_fails(self):
        tcp = self.ports.allocate(47, "tcp")
        self.env.update({f"SERVICE_{index}_PORT": str(port) for index, port in enumerate(range(tcp[0], tcp[1] + 1))})
        self.env["TCP_PORTS_RANGE"] = f"{tcp[0]}-{tcp[1]}"
        self.agent.allocate_ports.side_effect = RuntimeError("Max allowed is 47.")
        self.run_script("update-module.d/20allocate_video_gateway_ports")
        self.assertEqual(video_gateway.missing_port_vars(self.env), list(video_gateway.TCP_PORT_VARS) + [video_gateway.UDP_PORT_VAR])

    def test_partial_failure_keeps_what_was_allocated(self):
        self.existing_18_instance()
        real = self.ports.allocate

        def tcp_only(count, protocol, keep_existing=False):
            if protocol == "udp":
                raise RuntimeError("no UDP ports")
            return real(count, protocol, keep_existing)
        self.agent.allocate_ports.side_effect = tcp_only
        self.run_script("update-module.d/20allocate_video_gateway_ports")
        self.assertEqual(video_gateway.missing_port_vars(self.env), [video_gateway.UDP_PORT_VAR])
        self.agent.allocate_ports.side_effect = self.ports.allocate
        self.ports.calls.clear()
        self.run_script("update-module.d/20allocate_video_gateway_ports")
        self.assertEqual(self.ports.calls, [(1, "udp", True)])

    def test_update_scripts_order(self):
        names = sorted(os.listdir(ROOT / "update-module.d"))
        self.assertLess(names.index("20allocate_ports"), names.index("20allocate_video_gateway_ports"))
        self.assertLess(names.index("20allocate_video_gateway_ports"), names.index("21firewall_ports"))

    def test_firewall_opens_ice_on_udp_and_tcp(self):
        self.install()
        self.env.update({
            "NETHCTI_TLS_PORT": "1", "PHONEBOOK_LDAP_PORT": "2", "ASTERISK_RECORDING_SFTP_PORT": "3",
        })
        self.run_script("actions/create-module/90firewall")
        ports, replace = self.firewall[-1]
        self.assertTrue(replace)
        self.assertIn(self.env["MEDIAMTX_ICE_UDP_PORT"] + "/udp", ports)
        self.assertIn(self.env["MEDIAMTX_ICE_TCP_PORT"] + "/tcp", ports)
        for name in ("MEDIAMTX_WHEP_PORT", "MEDIAMTX_API_PORT", "MEDIAMTX_RTSP_PORT"):
            self.assertNotIn(self.env[name] + "/tcp", ports, f"{name} must stay on loopback")
        # Instances without the gateway ports keep the previous firewall
        for name in ("MEDIAMTX_ICE_UDP_PORT", "MEDIAMTX_ICE_TCP_PORT"):
            del self.env[name]
        self.run_script("actions/create-module/90firewall")
        self.assertFalse([p for p in self.firewall[-1][0] if "None" in p])

    def test_ports_list(self):
        self.install()
        environ = dict(self.env)
        with mock.patch.dict(os.environ, environ), mock.patch("sys.stdout") as stdout:
            load_script("ports_list", ROOT / "actions/get-ports-list/10read", {})
        output = json.loads("".join(call.args[0] for call in stdout.write.call_args_list))
        entries = {(e["name"], e["port"], e["protocol"]) for e in output}
        self.assertIn(("Video gateway ICE (UDP)", self.env["MEDIAMTX_ICE_UDP_PORT"], "udp"), entries)
        self.assertIn(("Video gateway ICE (TCP)", self.env["MEDIAMTX_ICE_TCP_PORT"], "tcp"), entries)

    def test_ice_env(self):
        self.assertEqual(video_gateway.ice_env({"address": "10.0.0.5", "public_address": "203.0.113.5"}), {
            "MEDIAMTX_PUBLIC_IP": "203.0.113.5", "MEDIAMTX_ICE_HOSTS": "203.0.113.5,10.0.0.5",
        })
        self.assertEqual(video_gateway.ice_env({"address": "203.0.113.5", "public_address": "203.0.113.5"}), {
            "MEDIAMTX_PUBLIC_IP": "203.0.113.5", "MEDIAMTX_ICE_HOSTS": "203.0.113.5",
        })
        # nethvoice-proxy not configured yet
        self.assertEqual(video_gateway.ice_env({"address": "127.0.0.1", "public_address": "127.0.0.1"}), {
            "MEDIAMTX_PUBLIC_IP": "", "MEDIAMTX_ICE_HOSTS": "",
        })


if __name__ == "__main__":
    unittest.main()
