#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

"""Which my.nethesis.it service answers the rebranding check.

A subscription moved to the new my.nethesis.it has a collect_url and
authenticates with its own credentials; one still on the old service asks
the public address with its key; without an enterprise subscription
nothing is asked.
"""

import json
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

from event_test_utils import load_script

ROOT = Path(__file__).resolve().parents[2] / "imageroot"

COLLECT_URL = "https://my.example.org/collect/api/systems"


class HTTPError(Exception):
    pass


def reply(status=200, body=None):
    response = mock.Mock(status_code=status)
    response.json.return_value = body if body is not None else {}
    if status >= 400:
        response.raise_for_status.side_effect = HTTPError(status)
    return response


class RebrandingActiveTest(unittest.TestCase):
    def setUp(self):
        self.requests = types.ModuleType("requests")
        self.requests.get = mock.Mock()
        self.rebranding = load_script(
            "rebranding", ROOT / "pypkg" / "rebranding.py", {"requests": self.requests}
        )

    def migrated(self, **extra):
        return {
            "provider": "nsent", "system_id": "NETH-0000", "auth_token": "my_secret",
            "collect_url": COLLECT_URL, **extra,
        }

    def test_no_subscription(self):
        self.assertFalse(self.rebranding.is_active({}))
        self.assertFalse(self.rebranding.is_active(None))
        self.requests.get.assert_not_called()

    def test_community_subscription_is_not_asked(self):
        self.assertFalse(self.rebranding.is_active({"provider": "nscom", "system_id": "abc", "auth_token": "x"}))
        self.requests.get.assert_not_called()

    def test_new_service_enabled(self):
        self.requests.get.return_value = reply(body={"code": 200, "data": {"enabled": True, "system": []}})
        self.assertTrue(self.rebranding.is_active(self.migrated()))
        self.requests.get.assert_called_once_with(
            f"{COLLECT_URL}/rebranding", auth=("NETH-0000", "my_secret"), timeout=mock.ANY,
        )

    def test_new_service_disabled(self):
        self.requests.get.return_value = reply(body={"code": 200, "data": {"enabled": False}})
        self.assertFalse(self.rebranding.is_active(self.migrated()))

    def test_new_service_ignores_the_old_secret(self):
        self.requests.get.return_value = reply(body={"data": {"enabled": True}})
        self.rebranding.is_active(self.migrated(legacy_auth_token="old"))
        self.assertEqual(self.requests.get.call_args.kwargs["auth"], ("NETH-0000", "my_secret"))

    def test_new_service_rejected_credentials(self):
        self.requests.get.return_value = reply(401, {"code": 401, "data": None})
        self.assertFalse(self.rebranding.is_active(self.migrated()))

    def test_new_service_error_is_raised(self):
        self.requests.get.return_value = reply(503, {"code": 503, "data": None})
        with self.assertRaises(HTTPError):
            self.rebranding.is_active(self.migrated())

    def test_old_service_enabled(self):
        self.requests.get.return_value = reply(body={"brand": "ACME", "products": {}})
        subscription = {"provider": "nsent", "system_id": "OLD-KEY", "auth_token": "secret"}
        self.assertTrue(self.rebranding.is_active(subscription))
        self.requests.get.assert_called_once_with(
            "https://my.nethesis.it/api/systems/rebranding/OLD-KEY", timeout=mock.ANY,
        )

    def test_old_service_disabled(self):
        self.requests.get.return_value = reply(body={"products": {}})
        self.assertFalse(self.rebranding.is_active({"provider": "nsent", "system_id": "OLD-KEY"}))

    def test_network_error_is_raised(self):
        self.requests.get.side_effect = ConnectionError("unreachable")
        with self.assertRaises(ConnectionError):
            self.rebranding.is_active(self.migrated())


class RebrandingActionsTest(unittest.TestCase):
    def run_action(self, path, rebranding, stdin="{}"):
        agent = types.ModuleType("agent")
        agent.redis_connect = mock.Mock()
        agent.set_env = mock.Mock()
        agent.run_helper = mock.Mock()
        agent.set_status = mock.Mock()
        agent.SD_ERR = ""
        self.exit_code = 0
        with mock.patch("sys.stdin", mock.Mock(read=mock.Mock(return_value=stdin))), \
                mock.patch("sys.stdout") as stdout, mock.patch("sys.stderr"):
            try:
                load_script("rebranding_action", ROOT / path, {"agent": agent, "rebranding": rebranding})
            except SystemExit as ex:
                self.exit_code = ex.code
        agent.redis_connect.return_value.hgetall.assert_called_with("cluster/subscription")
        return agent, "".join(call.args[0] for call in stdout.write.call_args_list)

    def answering(self, active):
        rebranding = types.ModuleType("rebranding")
        rebranding.is_active = mock.Mock(return_value=active)
        rebranding.check = lambda subscription: {
            "active": rebranding.is_active(subscription), "cached": False, "check_failed": False, "checked_at": "",
        }
        return rebranding

    def test_get_reports_the_state(self):
        for active in (True, False):
            _, output = self.run_action("actions/get-rebranding/10read", self.answering(active))
            self.assertIs(json.loads(output)["rebranding_active"], active)

    def test_set_saves_when_active(self):
        request = '{"rebranding_brand_name": "ACME Voice"}'
        agent, _ = self.run_action("actions/set-rebranding/10setenvs", self.answering(True), request)
        self.assertEqual(self.exit_code, 0)
        agent.set_env.assert_any_call("BRAND_NAME", "ACME Voice")
        agent.run_helper.assert_called()

    def test_set_fails_when_not_active(self):
        request = '{"rebranding_brand_name": "ACME Voice"}'
        agent, _ = self.run_action("actions/set-rebranding/10setenvs", self.answering(False), request)
        self.assertEqual(self.exit_code, 2)
        agent.set_status.assert_called_with("validation-failed")
        agent.set_env.assert_not_called()
        agent.run_helper.assert_not_called()

    def test_set_fails_when_credentials_are_rejected(self):
        requests = types.ModuleType("requests")
        requests.get = mock.Mock(return_value=reply(401, {"code": 401, "data": None}))
        rebranding = load_script("rebranding", ROOT / "pypkg" / "rebranding.py", {"requests": requests})
        subscription = {
            "provider": "nsent", "system_id": "NETH-0000", "auth_token": "my_secret",
            "collect_url": COLLECT_URL,
        }
        rebranding_module = types.ModuleType("rebranding")
        cache = tempfile.TemporaryDirectory()
        self.addCleanup(cache.cleanup)
        rebranding_module.check = lambda _: rebranding.check(subscription, cache_path=f"{cache.name}/status.json")
        agent, _ = self.run_action(
            "actions/set-rebranding/10setenvs", rebranding_module, '{"rebranding_brand_name": "ACME Voice"}',
        )
        requests.get.assert_called_once()
        self.assertEqual(self.exit_code, 2)
        agent.set_env.assert_not_called()
        agent.run_helper.assert_not_called()


if __name__ == "__main__":
    unittest.main()
