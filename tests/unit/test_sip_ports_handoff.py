#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import json
import os
import types
import unittest
from pathlib import Path
from unittest import mock

from event_test_utils import load_script


ROOT = Path(__file__).resolve().parents[2] / "imageroot"


class Refused(Exception):
    """The API server refuses the task: the caller has no role for the
    action, or the request reached a worker node."""
    status = 403


class SipPortsHandoffTest(unittest.TestCase):
    def setUp(self):
        # An existing dedicated SIP UDP port in an oversized allocation.
        self.env = {
            "NODE_ID": "1", "MODULE_ID": "nethvoice1",
            "UDP_PORTS_RANGE": "10000-12002",
            "ASTERISK_SIP_PORT": "5061", "ASTERISK_SIP_UDP_PORT": "12002",
            "ASTERISK_RTPSTART": "10000", "ASTERISK_RTPEND": "10398",
            "JANUS_SIP_RTPSTART": "10399", "JANUS_SIP_RTPEND": "10797",
            "JANUS_RTPSTART": "10798", "JANUS_RTPEND": "10996",
            "SATELLITE_RTP_PORT": "10997", "ASTERISK_IAX_PORT": "10998",
            "NETHVOICE_MIDDLEWARE_PORT": "2000", "ASTERISK_WSS_PORT": "2001",
            "ASTERISK_RECORDING_SFTP_PORT": "2002", "ASTERISK_WS_PORT": "2003",
            "SATELLITE_MQTT_PORT": "2004", "SATELLITE_HTTP_PORT": "2005",
            "SATELLITE_PGSQL_PORT": "2006",
            "CHAT_C2S_PORT": "2007", "CHAT_HTTP_PORT": "2008",
            "CHAT_COMPONENT_PORT": "2009", "CHAT_GW_PORT": "2010",
        }
        self.rules = [self.rule("12002")]
        self.trunks = [{
            "rule": "provider",
            "destination": {"uri": "sip:10.0.0.1:12002;transport=udp"},
        }]
        # The proxy has the proxy bypass list, with no item
        self.proxy_has_bypass = True
        self.bypass_port = None
        # The proxy finds the instance in the service discovery
        self.proxy_sees_instance = True
        # The SIP port of the instance, as the proxy sees it
        self.published_port = "12002"
        self.bypass_sync = mock.Mock(side_effect=self.move_bypass_rule)
        self.agent = types.ModuleType("agent")
        self.agent.tasks = types.ModuleType("agent.tasks")
        self.agent.tasks.run = mock.Mock(side_effect=self.proxy_task)
        self.agent.read_envfile = lambda _: self.env.copy()
        self.agent.set_env = lambda key, value: self.env.update({key: str(value)})
        self.agent.unset_env = lambda key: self.env.pop(key, None)
        self.agent.allocate_ports = mock.Mock(return_value=(20000, 20999))
        self.agent.list_rich_rules = mock.Mock(side_effect=lambda **_: self.rules[:])
        self.agent.add_rich_rules = mock.Mock(side_effect=self.add_rules)
        self.agent.remove_rich_rules = mock.Mock(side_effect=self.remove_rules)
        self.agent.resolve_agent_id = mock.Mock(return_value="module/proxy1")
        self.agent.redis_connect = mock.MagicMock()
        rdb = self.agent.redis_connect.return_value.__enter__.return_value
        rdb.hget.return_value = "10.0.0.1"
        rdb.sismember.side_effect = self.proxy_role_has
        self.agent.assert_exp = self.assertTrue
        self.agent.SD_WARNING = self.agent.SD_INFO = self.agent.SD_ERR = ""

    @staticmethod
    def rule(port):
        return f'rule family="ipv4" forward-port port="5060" protocol="udp" to-port="{port}"'

    def add_rules(self, rules):
        self.rules.extend(rules)
        return True

    def remove_rules(self, rules):
        for rule in rules:
            self.rules.remove(rule)
        return True

    @staticmethod
    def bypass_rule(port, destination="192.168.10.1", proxy="nethvoice-proxy1"):
        """A redirect of the proxy bypass list, with the name of its proxy.
        Without proxy, a rule made by hand with the same form."""
        rule = (
            'rule priority="-10" family="ipv4" source address="192.168.10.245" '
            f'destination address="{destination}" forward-port port="5060" protocol="udp" to-port="{port}"'
        )
        if proxy:
            rule += f' log prefix="{proxy}-bypass" level="debug" limit value="2/d"'
        return rule

    def add_bypass_item(self):
        """The proxy has an item for this instance in its proxy bypass list."""
        self.bypass_port = "12002"
        self.rules.append(self.bypass_rule("12002"))

    def move_bypass_rule(self):
        """The proxy moves its rule to the SIP port the instance published.
        The update publishes it before 97proxy_bypass_rules. The rule of an
        instance the proxy does not see is removed."""
        published = self.published_port if self.proxy_sees_instance else None
        if self.bypass_port and self.bypass_port != published:
            if self.bypass_rule(self.bypass_port) in self.rules:
                self.rules.remove(self.bypass_rule(self.bypass_port))
            if published:
                self.rules.append(self.bypass_rule(published))
                self.bypass_port = published

    def proxy_role_has(self, key, action):
        self.assertEqual((key, action), ("module/proxy1/roles/routeadm", "sync-bypass-rules"))
        return self.proxy_has_bypass

    def proxy_task(self, *, action, data, **_):
        if action == "sync-bypass-rules":
            if not self.proxy_has_bypass:
                raise Refused()
            self.bypass_sync()
            instances, sources = [], []
            if self.proxy_sees_instance:
                instances.append({"module_id": "nethvoice1", "port": int(self.published_port)})
            if self.bypass_port:
                sources.append({
                    "address": "192.168.10.245", "module_id": "nethvoice1",
                    "port": int(self.bypass_port) if self.proxy_sees_instance else None,
                })
            return {"exit_code": 0, "output": {"instances": instances, "sources": sources}}
        if action == "list-trunks":
            return {"exit_code": 0, "output": self.trunks}
        self.assertEqual(action, "add-trunk")
        for trunk in self.trunks:
            if trunk["rule"] == data["rule"]:
                trunk["destination"] = data["destination"]
        return {"exit_code": 0}

    def run_script(self, name, directory="update-module.d"):
        # The proxy sees a new SIP port only after 96publish_srv_keys
        if directory == "update-module.d" and name > "96":
            self.published_port = self.env["ASTERISK_SIP_UDP_PORT"]
        try:
            with mock.patch("time.sleep"):
                load_script("sip_handoff", ROOT / directory / name, {
                    "agent": self.agent, "agent.tasks": self.agent.tasks,
                })
        except SystemExit as ex:
            self.assertEqual(ex.code, 0)

    def update(self):
        for name in (
            "20allocate_ports", "25rewrite_sip_portforward",
            "91repoint_proxy_trunks", "97proxy_bypass_rules",
            "99clear_ports_handoff",
        ):
            self.run_script(name)

    def assert_migrated(self):
        self.assertEqual(self.rules, [self.rule("20999")])
        self.assertEqual(self.trunks[0]["destination"]["uri"],
                         "sip:10.0.0.1:20999;transport=udp")
        self.assertNotIn("PREVIOUS_SIP_UDP_PORT", self.env)
        self.assertNotIn("PREVIOUS_SIP_UDP_PORTS", self.env)
        self.assertNotIn("SIP_PORTFORWARD_MIGRATED", self.env)
        self.assertNotIn("SIP_PROXY_TRUNKS_MIGRATED", self.env)
        self.assertNotIn("SIP_PROXY_BYPASS_MIGRATED", self.env)
        self.agent.allocate_ports.assert_called_once_with(1000, "udp")

    def test_configure_refreshes_aliases_on_already_migrated_instance(self):
        old_uri, new_uri = "sip:10.0.0.1:5061", "sip:10.0.0.1:12002"
        routes = [{"domain": domain, "address": [
            {"uri": old_uri + ";transport=udp;lr", "description": "custom"},
            {"uri": "sip:10.0.0.2:5061", "description": "other"},
            {"uri": old_uri + ";transport=tcp", "description": "tcp"},
        ]} for domain in ("alias-a.example.org", "alias-b.example.org")]
        self.agent.list_service_providers = mock.Mock(return_value=[{
            "host": "10.0.0.1", "fqdn": "proxy.example.org", "port": "5060",
        }])
        self.agent.tasks.run.side_effect = lambda **kw: {
            "exit_code": 0, "output": routes if kw["action"] == "list-routes" else "",
        }
        with mock.patch.dict(os.environ, self.env | {"NETHVOICE_HOST": "pbx.example.org"}):
            for _ in range(2):
                self.agent.tasks.run.reset_mock()
                self.run_script("60sip_proxy", "actions/configure-module")
                writes = [c.kwargs["data"] for c in self.agent.tasks.run.call_args_list
                          if c.kwargs["action"] == "add-route"]
                self.assertEqual([r["domain"] for r in writes],
                                 ["pbx.example.org", "alias-a.example.org", "alias-b.example.org"])
                for route in writes[1:]:
                    self.assertEqual(route["address"], [
                        {"uri": new_uri + ";transport=udp;lr", "description": "custom"},
                        {"uri": "sip:10.0.0.2:5061", "description": "other"},
                        {"uri": old_uri + ";transport=tcp", "description": "tcp"},
                    ])

    def test_configure_refreshes_aliases_using_previous_udp_ports(self):
        self.env.update(PREVIOUS_SIP_UDP_PORTS='["8000", "9000"]')
        self.run_script("20allocate_ports")
        routes = [{"domain": "alias.example.org", "address": [
            {"uri": f"sip:10.0.0.1:{port}", "description": "custom"}
            for port in ("12002", "8000", "9000")
        ]}]
        self.agent.list_service_providers = mock.Mock(return_value=[{
            "host": "10.0.0.1", "fqdn": "proxy.example.org", "port": "5060",
        }])
        self.agent.tasks.run.side_effect = lambda **kw: {
            "exit_code": 0, "output": routes if kw["action"] == "list-routes" else "",
        }
        with mock.patch.dict(os.environ, self.env | {"NETHVOICE_HOST": "pbx.example.org"}):
            os.environ["AGENT_TASK_ACTION"] = "configure-module"
            self.run_script("60sip_proxy", "actions/configure-module")
            self.assertEqual(self.agent.tasks.run.call_args.kwargs["data"], {})
            os.environ["AGENT_TASK_ACTION"] = "update-module"
            self.run_script("60sip_proxy", "actions/configure-module")
        self.assertEqual(self.agent.tasks.run.call_args.kwargs["data"], {
            "domain": "alias.example.org", "address": [
                {"uri": "sip:10.0.0.1:20999", "description": "custom"},
            ] * 3,
        })

    def test_alias_failures_are_best_effort(self):
        self.agent.list_service_providers = mock.Mock(return_value=[{
            "host": "10.0.0.1", "fqdn": "proxy.example.org", "port": "5060",
        }])
        for failure in ("list-routes", "alias-a.example.org"):
            for raises in (False, True):
                with self.subTest(failure=failure, raises=raises):
                    routes = [{"domain": domain, "address": [{
                        "uri": "sip:10.0.0.1:5061", "description": "custom",
                    }]} for domain in ("alias-a.example.org", "alias-b.example.org")]

                    def proxy_task(*, action, data, **_):
                        if action == failure or data.get("domain") == failure:
                            if raises:
                                raise RuntimeError("Proxy unavailable")
                            return {"exit_code": 1}
                        return {"exit_code": 0, "output": routes if action == "list-routes" else ""}

                    self.agent.tasks.run.reset_mock()
                    self.agent.tasks.run.side_effect = proxy_task
                    with mock.patch.dict(os.environ, self.env | {"NETHVOICE_HOST": "pbx.example.org"}), \
                            mock.patch("sys.stderr") as stderr:
                        self.run_script("60sip_proxy", "actions/configure-module")
                    writes = [c.kwargs["data"]["domain"] for c in self.agent.tasks.run.call_args_list
                              if c.kwargs["action"] == "add-route"]
                    self.assertEqual(writes, ["pbx.example.org"] if failure == "list-routes" else
                                     ["pbx.example.org", "alias-a.example.org", "alias-b.example.org"])
                    stderr.write.assert_called()

    def test_main_route_failure_still_aborts_configuration(self):
        self.agent.list_service_providers = mock.Mock(return_value=[{
            "host": "10.0.0.1", "fqdn": "proxy.example.org", "port": "5060",
        }])
        self.agent.tasks.run.side_effect = None
        self.agent.tasks.run.return_value = {"exit_code": 1}
        with mock.patch.dict(os.environ, self.env | {"NETHVOICE_HOST": "pbx.example.org"}):
            with self.assertRaises(AssertionError):
                self.run_script("60sip_proxy", "actions/configure-module")
        self.agent.tasks.run.assert_called_once()

    def test_success_clears_handoff(self):
        self.update()
        self.assert_migrated()

    def test_firewall_lookup_failure_retries_on_next_update(self):
        self.agent.list_rich_rules.side_effect = RuntimeError("firewall unavailable")
        self.update()
        self.assertEqual(self.env["PREVIOUS_SIP_UDP_PORT"], "12002")
        self.agent.list_rich_rules.side_effect = lambda **_: self.rules[:]
        self.update()
        self.assert_migrated()

    def test_firewall_add_failure_keeps_original_for_retry(self):
        self.agent.add_rich_rules.side_effect = None
        self.agent.add_rich_rules.return_value = False
        self.update()
        self.assertEqual(self.rules, [self.rule("12002")])
        self.agent.remove_rich_rules.assert_not_called()
        self.assertIn("PREVIOUS_SIP_UDP_PORT", self.env)
        self.agent.add_rich_rules.side_effect = self.add_rules
        self.update()
        self.assert_migrated()

    def test_firewall_remove_failure_retries_without_duplicate_replacement(self):
        self.agent.remove_rich_rules.side_effect = None
        self.agent.remove_rich_rules.return_value = False
        self.update()
        self.assertEqual(set(self.rules), {self.rule("12002"), self.rule("20999")})
        self.assertIn("PREVIOUS_SIP_UDP_PORT", self.env)
        self.agent.remove_rich_rules.side_effect = self.remove_rules
        self.update()
        self.assert_migrated()
        self.agent.add_rich_rules.assert_called_once()

    def test_proxy_bypass_rules_are_left_to_the_proxy(self):
        self.add_bypass_item()
        self.update()
        # 25rewrite_sip_portforward did not add the rule the proxy moved
        self.agent.add_rich_rules.assert_called_once_with([self.rule("20999")])
        self.assertEqual(set(self.rules), {self.rule("20999"), self.bypass_rule("20999")})
        self.assertNotIn("PREVIOUS_SIP_UDP_PORT", self.env)
        self.assertNotIn("SIP_PROXY_BYPASS_MIGRATED", self.env)

    def test_manual_rule_with_the_form_of_a_proxy_bypass_rule_still_moves(self):
        # Same priority, destination address and port, without the name of
        # a proxy
        manual = self.bypass_rule("12002", proxy=None)
        moved = self.bypass_rule("20999", proxy=None)
        for proxy in ("with a proxy bypass list", "without a proxy bypass list", "old", "missing", "not answering"):
            with self.subTest(proxy=proxy):
                self.setUp()
                expected = {self.rule("20999"), moved}
                if proxy == "with a proxy bypass list":
                    self.add_bypass_item()
                    expected.add(self.bypass_rule("20999"))
                elif proxy == "old":
                    self.proxy_has_bypass = False
                elif proxy == "missing":
                    self.agent.resolve_agent_id.return_value = None
                    self.trunks.clear()
                elif proxy == "not answering":
                    self.bypass_sync.side_effect = RuntimeError("proxy unavailable")
                self.rules.append(manual)
                self.update()
                self.assertEqual(set(self.rules), expected)
                self.assertEqual("PREVIOUS_SIP_UDP_PORT" in self.env, proxy == "not answering")

    def test_firewall_step_does_not_ask_the_proxy(self):
        self.add_bypass_item()
        self.run_script("20allocate_ports")
        self.run_script("25rewrite_sip_portforward")
        self.agent.tasks.run.assert_not_called()
        self.assertEqual(set(self.rules), {self.rule("20999"), self.bypass_rule("12002")})

    def test_updater_does_not_write_a_proxy_bypass_rule_after_the_proxy_uninstall(self):
        # The rules of two proxies, one of them at an address and a port
        # it has just moved to: nobody was asked about them
        mine = self.bypass_rule("12002")
        other = self.bypass_rule("12002", destination="192.168.20.1", proxy="nethvoice-proxy12").replace(
            'port="5060"', 'port="5070"')
        self.rules.extend([mine, other])

        def list_then_uninstall(**_):
            # The proxies are uninstalled after this step read the
            # firewall: they remove their rules, and their agents stop
            listed = self.rules[:]
            self.rules.remove(mine)
            self.rules.remove(other)
            self.agent.list_rich_rules.side_effect = lambda **_: self.rules[:]
            self.agent.resolve_agent_id.return_value = None
            return listed

        self.agent.list_rich_rules.side_effect = list_then_uninstall
        self.trunks.clear()
        self.update()
        self.assertEqual(self.rules, [self.rule("20999")])
        self.assertNotIn("PREVIOUS_SIP_UDP_PORT", self.env)

    def test_proxy_that_does_not_answer_keeps_the_handoff(self):
        self.add_bypass_item()
        # The agent of the proxy is stopping
        self.bypass_sync.side_effect = RuntimeError("proxy unavailable")
        self.update()
        self.assertEqual(set(self.rules), {self.rule("20999"), self.bypass_rule("12002")})
        self.assertNotIn("SIP_PROXY_BYPASS_MIGRATED", self.env)
        self.assertEqual(self.env["PREVIOUS_SIP_UDP_PORT"], "12002")
        # The next update asks again, and the proxy moves its rule
        self.bypass_sync.side_effect = self.move_bypass_rule
        self.update()
        self.assertEqual(set(self.rules), {self.rule("20999"), self.bypass_rule("20999")})
        self.assertNotIn("PREVIOUS_SIP_UDP_PORT", self.env)

    def test_refused_task_keeps_the_handoff(self):
        self.add_bypass_item()
        # The proxy has the action, and the task is refused: a missing
        # role, or a request that reached a worker node
        self.bypass_sync.side_effect = Refused()
        self.update()
        self.assertEqual(set(self.rules), {self.rule("20999"), self.bypass_rule("12002")})
        self.assertNotIn("SIP_PROXY_BYPASS_MIGRATED", self.env)
        self.assertEqual(self.env["PREVIOUS_SIP_UDP_PORT"], "12002")
        self.bypass_sync.side_effect = self.move_bypass_rule
        self.update()
        self.assertEqual(set(self.rules), {self.rule("20999"), self.bypass_rule("20999")})
        self.assertNotIn("PREVIOUS_SIP_UDP_PORT", self.env)

    def test_unknown_proxy_actions_keep_the_handoff(self):
        self.add_bypass_item()
        rdb = self.agent.redis_connect.return_value.__enter__.return_value
        rdb.sismember.side_effect = RuntimeError("redis unavailable")
        self.update()
        self.bypass_sync.assert_not_called()
        self.assertEqual(self.env["PREVIOUS_SIP_UDP_PORT"], "12002")
        rdb.sismember.side_effect = self.proxy_role_has
        self.update()
        self.assertEqual(set(self.rules), {self.rule("20999"), self.bypass_rule("20999")})
        self.assertNotIn("PREVIOUS_SIP_UDP_PORT", self.env)

    def test_instance_the_proxy_does_not_see_keeps_the_handoff(self):
        self.add_bypass_item()
        # The SIP service of the instance is missing from the service
        # discovery: the proxy removes the rules and keeps the item
        self.proxy_sees_instance = False
        self.update()
        self.assertEqual(self.rules, [self.rule("20999")])
        self.assertNotIn("SIP_PROXY_BYPASS_MIGRATED", self.env)
        self.assertEqual(self.env["PREVIOUS_SIP_UDP_PORT"], "12002")
        # The proxy finds the instance again
        self.proxy_sees_instance = True
        self.update()
        self.assertEqual(set(self.rules), {self.rule("20999"), self.bypass_rule("20999")})
        self.assertNotIn("PREVIOUS_SIP_UDP_PORT", self.env)

    def test_instance_not_seen_keeps_the_handoff_without_items_too(self):
        # No item in the list now, but the answer of a proxy that does
        # not see the new port says nothing
        self.proxy_sees_instance = False
        self.update()
        self.assertEqual(self.env["PREVIOUS_SIP_UDP_PORT"], "12002")

    def test_proxy_bypass_rules_not_moved_retry_on_next_update(self):
        self.add_bypass_item()
        # The proxy lost the event, and its action fails when it has to
        # move the rules

        def fail_to_move():
            if self.published_port != self.bypass_port:
                raise RuntimeError("firewall unavailable")

        self.bypass_sync.side_effect = fail_to_move
        self.update()
        self.assertEqual(set(self.rules), {self.rule("20999"), self.bypass_rule("12002")})
        self.assertNotIn("SIP_PROXY_BYPASS_MIGRATED", self.env)
        self.assertEqual(self.env["PREVIOUS_SIP_UDP_PORT"], "12002")
        self.bypass_sync.side_effect = self.move_bypass_rule
        self.update()
        self.assertEqual(set(self.rules), {self.rule("20999"), self.bypass_rule("20999")})
        self.assertNotIn("PREVIOUS_SIP_UDP_PORT", self.env)
        self.assertNotIn("PREVIOUS_SIP_UDP_PORTS", self.env)

    def test_proxy_bypass_rules_still_on_the_old_port_retry_on_next_update(self):
        self.add_bypass_item()
        # The proxy answers and sees the new port, but its rules stay
        self.bypass_sync.side_effect = None
        self.update()
        self.assertEqual(self.env["PREVIOUS_SIP_UDP_PORT"], "12002")
        self.assertNotIn("SIP_PROXY_BYPASS_MIGRATED", self.env)
        self.bypass_sync.side_effect = self.move_bypass_rule
        self.update()
        self.assertEqual(set(self.rules), {self.rule("20999"), self.bypass_rule("20999")})
        self.assertNotIn("PREVIOUS_SIP_UDP_PORT", self.env)

    def test_proxy_that_sees_the_new_port_late_is_asked_again(self):
        self.add_bypass_item()
        # Two answers with the old port, then the proxy sees the new one
        late = ["12002", "12002"]

        def sync():
            if late:
                self.published_port = late.pop(0)
            else:
                self.published_port = self.env["ASTERISK_SIP_UDP_PORT"]
            self.move_bypass_rule()

        self.bypass_sync.side_effect = sync
        self.update()
        self.assertEqual(self.bypass_sync.call_count, 3)
        self.assertEqual(set(self.rules), {self.rule("20999"), self.bypass_rule("20999")})
        self.assertNotIn("PREVIOUS_SIP_UDP_PORT", self.env)

    def test_proxy_without_proxy_bypass_list_confirms_success(self):
        # A proxy older than the proxy bypass list has no such action
        self.proxy_has_bypass = False
        self.update()
        self.assert_migrated()
        self.bypass_sync.assert_not_called()

    def test_update_that_does_not_move_the_port_leaves_the_proxy_alone(self):
        self.add_bypass_item()
        self.update()
        self.bypass_sync.reset_mock()
        self.agent.add_rich_rules.reset_mock()
        self.agent.remove_rich_rules.reset_mock()
        # A routine update: the SIP UDP port stays where it is
        self.update()
        self.bypass_sync.assert_not_called()
        self.agent.add_rich_rules.assert_not_called()
        self.agent.remove_rich_rules.assert_not_called()
        self.assertNotIn("SIP_PROXY_BYPASS_MIGRATED", self.env)

    def test_proxy_list_and_write_failures_retry_on_next_update(self):
        for failed_action in ("list-trunks", "add-trunk"):
            with self.subTest(action=failed_action):
                self.setUp()

                def fail_task(*, action, **kwargs):
                    if action == failed_action:
                        return {"exit_code": 1}
                    return self.proxy_task(action=action, **kwargs)

                self.agent.tasks.run.side_effect = fail_task
                self.update()
                self.assertEqual(self.env["PREVIOUS_SIP_UDP_PORT"], "12002")
                self.agent.tasks.run.side_effect = self.proxy_task
                self.update()
                self.assert_migrated()

    def test_missing_node_address_retains_handoff(self):
        lookup = self.agent.redis_connect.return_value.__enter__.return_value.hget
        lookup.return_value = None
        self.update()
        self.assertIn("PREVIOUS_SIP_UDP_PORT", self.env)
        lookup.return_value = "10.0.0.1"
        self.update()
        self.assert_migrated()

    def test_empty_scans_and_absent_proxy_confirm_success(self):
        self.rules.clear()
        self.agent.resolve_agent_id.return_value = None
        self.update()
        self.assertNotIn("PREVIOUS_SIP_UDP_PORT", self.env)
        self.assertNotIn("PREVIOUS_SIP_UDP_PORTS", self.env)

    def test_skipped_consumer_cannot_reuse_previous_success(self):
        self.agent.tasks.run.side_effect = RuntimeError("proxy unavailable")
        self.update()
        self.assertIn("SIP_PORTFORWARD_MIGRATED", self.env)
        self.run_script("20allocate_ports")
        self.agent.tasks.run.side_effect = self.proxy_task
        self.run_script("91repoint_proxy_trunks")
        self.run_script("99clear_ports_handoff")
        self.assertIn("PREVIOUS_SIP_UDP_PORT", self.env)

    def test_another_port_move_keeps_all_pending_ports(self):
        self.env["PREVIOUS_SIP_UDP_PORT"] = "9000"
        self.env["PREVIOUS_SIP_UDP_PORTS"] = '["8000"]'
        self.rules.extend([self.rule("8000"), self.rule("9000")])
        self.run_script("20allocate_ports")
        self.assertEqual(json.loads(self.env["PREVIOUS_SIP_UDP_PORTS"]),
                         ["12002", "8000", "9000"])
        self.run_script("25rewrite_sip_portforward")
        self.run_script("91repoint_proxy_trunks")
        self.run_script("97proxy_bypass_rules")
        self.run_script("99clear_ports_handoff")
        self.assert_migrated()

    def test_restore_clears_source_instance_retry_state(self):
        self.run_script("20allocate_ports")
        self.env["SIP_PORTFORWARD_MIGRATED"] = "20999"
        self.env["SIP_PROXY_TRUNKS_MIGRATED"] = "20999"
        self.env["SIP_PROXY_BYPASS_MIGRATED"] = "20999"
        self.run_script("24clear_ports_migration", "actions/restore-module")
        for key in ("PREVIOUS_SIP_UDP_PORT", "PREVIOUS_SIP_UDP_PORTS",
                    "SIP_PORTFORWARD_MIGRATED", "SIP_PROXY_TRUNKS_MIGRATED",
                    "SIP_PROXY_BYPASS_MIGRATED"):
            self.assertNotIn(key, self.env)


if __name__ == "__main__":
    unittest.main()
