#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import io
import json
import os
import types
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from event_test_utils import load_script


ROOT = Path(__file__).resolve().parents[2] / "imageroot"
ACTIONS = ROOT / "actions"


class FakeRedis:
    def __init__(self, environments):
        self.environments = environments

    def scan_iter(self, match):
        self.match = match
        return iter(f"module/{module_id}/environment" for module_id in self.environments)

    def hgetall(self, key):
        return dict(self.environments[key.split("/")[1]])


def instance(domain, image="nethvoice"):
    return {"IMAGE_URL": f"ghcr.io/nethserver/{image}:1.9.0", "USER_DOMAIN": domain}


ENVIRONMENTS = {
    "nethvoice1": instance("ad.example.org"),
    "nethvoice3": instance("ldap.example.org"),
    "nethvoice2": instance("ldap.example.org"),
    # not configured yet
    "nethvoice4": instance(""),
    # other modules bound to a domain are not NethVoice instances
    "nethvoice-proxy1": instance("other.example.org", "nethvoice-proxy"),
    "mail1": instance("other.example.org", "mail"),
    "nextcloud1": {"USER_DOMAIN": "other.example.org"},
}


def fake_agent(rdb):
    agent = types.ModuleType("agent")
    agent.set_env = mock.Mock()
    agent.set_status = mock.Mock()
    agent.set_weight = mock.Mock()
    agent.read_envfile = lambda path: {}
    agent.get_route = lambda name: {}
    agent.redis_connect = mock.Mock(return_value=rdb)
    agent.resolve_agent_id = lambda agent_id: None
    agent.get_image_name_from_url = lambda url: url.rsplit("/", 1)[-1].split(":", 1)[0] if url else ""
    return agent


def fake_ldapproxy():
    ldapproxy = types.ModuleType("agent.ldapproxy")

    class Ldapproxy:
        def get_domain(self, domain):
            if domain not in ("ad.example.org", "ldap.example.org", "free.example.org"):
                return None
            return {"host": "127.0.0.1", "port": 20000, "base_dn": "dc=example,dc=org", "bind_password": "s3cret",
                    "schema": "rfc2307"}

    ldapproxy.Ldapproxy = Ldapproxy
    return ldapproxy


class UserDomainTestCase(unittest.TestCase):
    def setUp(self):
        self.rdb = FakeRedis(ENVIRONMENTS)
        self.agent = fake_agent(self.rdb)
        self.fakes = {"agent": self.agent, "agent.ldapproxy": fake_ldapproxy()}
        self.module = load_script("nethvoice_user_domain", ROOT / "pypkg" / "nethvoice_user_domain.py", self.fakes)
        self.fakes["nethvoice_user_domain"] = self.module
        # get-configuration asks the freepbx container (see test_nethvoice_admin_user)
        admin_user = types.ModuleType("nethvoice_admin_user")
        admin_user.applied_administrator = lambda: None
        admin_user.freepbx_running = lambda: False
        self.fakes["nethvoice_admin_user"] = admin_user

    def run_script(self, path, environ, request=None):
        output = io.StringIO()
        stdin = io.StringIO(json.dumps(request or {}))
        with mock.patch.dict(os.environ, environ, clear=True), mock.patch("sys.stdin", stdin), \
                redirect_stdout(output):
            try:
                load_script(path.name.replace("-", "_"), path, self.fakes)
            except SystemExit as exit:
                return exit.code, output.getvalue()
        return 0, output.getvalue()


class InUseTest(UserDomainTestCase):
    def test_other_nethvoice_instances_are_found(self):
        self.assertEqual(self.module.in_use("nethvoice4", self.rdb), {
            "ad.example.org": ["nethvoice1"],
            "ldap.example.org": ["nethvoice2", "nethvoice3"],
        })
        self.assertEqual(self.rdb.match, "module/*/environment")

    def test_this_instance_is_left_out(self):
        self.assertEqual(self.module.in_use("nethvoice1", self.rdb), {"ldap.example.org": ["nethvoice2", "nethvoice3"]})
        self.assertEqual(self.module.in_use("nethvoice2", self.rdb)["ldap.example.org"], ["nethvoice3"])

    def test_the_replica_is_read_by_default(self):
        self.module.in_use("nethvoice1")
        self.agent.redis_connect.assert_called_once_with(use_replica=True)

    def test_conflicts(self):
        in_use = self.module.in_use("nethvoice1", self.rdb)
        # the current domain is always kept, even when another instance uses it
        self.assertEqual(self.module.conflicts("ldap.example.org", "ldap.example.org", in_use), [])
        self.assertEqual(self.module.conflicts("free.example.org", "ad.example.org", in_use), [])
        self.assertEqual(self.module.conflicts("ldap.example.org", "ad.example.org", in_use), ["nethvoice2", "nethvoice3"])
        self.assertEqual(self.module.conflicts("ldap.example.org", "", in_use), ["nethvoice2", "nethvoice3"])
        self.assertEqual(self.module.conflicts("free.example.org", "", in_use), [])


class ValidateUserDomainTest(UserDomainTestCase):
    STEP = ACTIONS / "configure-module" / "10validate_user_domain"

    def validate(self, requested, module_id="nethvoice1", current=None):
        environ = {"MODULE_ID": module_id}
        if current is not None:
            environ["USER_DOMAIN"] = current
        return self.run_script(self.STEP, environ, {"user_domain": requested})

    def assert_passes(self, *args, **kwargs):
        self.assertEqual(self.validate(*args, **kwargs), (0, ""))
        self.agent.set_status.assert_not_called()

    def assert_in_use(self, requested, *args, **kwargs):
        code, output = self.validate(requested, *args, **kwargs)
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(output), [{"field": "user_domain", "parameter": "user_domain", "value": requested,
                                               "error": "user_domain_in_use"}])
        self.agent.set_status.assert_called_once_with("validation-failed")

    def test_the_unchanged_domain_passes(self):
        self.assert_passes("ad.example.org", current="ad.example.org")

    def test_the_unchanged_domain_passes_even_if_another_instance_uses_it(self):
        # development machines, clone and restore
        self.assert_passes("ldap.example.org", "nethvoice2", current="ldap.example.org")

    def test_a_new_free_domain_passes(self):
        self.assert_passes("free.example.org", current="ad.example.org")

    def test_a_new_domain_used_by_another_instance_is_refused(self):
        self.assert_in_use("ldap.example.org", current="ad.example.org")

    def test_no_current_domain_and_a_free_domain_passes(self):
        self.assert_passes("free.example.org", "nethvoice4", current="")
        self.agent.set_status.reset_mock()
        self.assert_passes("free.example.org", "nethvoice5")

    def test_no_current_domain_and_a_domain_in_use_is_refused(self):
        self.assert_in_use("ad.example.org", "nethvoice4", current="")
        self.agent.set_status.reset_mock()
        self.assert_in_use("ad.example.org", "nethvoice5")

    def test_an_unknown_domain_is_still_refused_first(self):
        code, output = self.validate("missing.example.org", current="ad.example.org")
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(output)[0]["error"], "domain_not_found")

    def test_the_error_is_translated(self):
        for lang in ("en", "it"):
            strings = json.loads((ROOT.parent / "ui" / "public" / "i18n" / lang / "translation.json").read_text())
            self.assertTrue(strings["settings"]["user_domain_in_use"], lang)


class ReadActionsTest(UserDomainTestCase):
    EXPECTED = {"ldap.example.org": ["nethvoice2", "nethvoice3"]}

    def test_get_configuration(self):
        code, output = self.run_script(ACTIONS / "get-configuration" / "20read",
                                       {"MODULE_ID": "nethvoice1", "USER_DOMAIN": "ad.example.org"})
        self.assertEqual(code, 0)
        config = json.loads(output)
        self.assertEqual(config["user_domain"], "ad.example.org")
        self.assertEqual(config["user_domains_in_use"], self.EXPECTED)
        schema = json.loads((ACTIONS / "get-configuration" / "validate-output.json").read_text())
        self.assertEqual(schema["properties"]["user_domains_in_use"]["type"], "object")

    def test_get_configuration_before_the_first_configuration(self):
        code, output = self.run_script(ACTIONS / "get-configuration" / "20read", {"MODULE_ID": "nethvoice4"})
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(output)["user_domains_in_use"],
                         {"ad.example.org": ["nethvoice1"], "ldap.example.org": ["nethvoice2", "nethvoice3"]})

    def test_get_defaults(self):
        # used by the first configuration wizard
        timedatectl = mock.Mock(side_effect=["Europe/Rome\nUTC\n", "Europe/Rome\n"])
        with mock.patch("subprocess.check_output", timedatectl):
            code, output = self.run_script(ACTIONS / "get-defaults" / "10defaults", {"MODULE_ID": "nethvoice1"})
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(output)["user_domains_in_use"], self.EXPECTED)
        schema = json.loads((ACTIONS / "get-defaults" / "validate-output.json").read_text())
        self.assertIn("user_domains_in_use", schema["properties"])


class LifecycleTest(unittest.TestCase):
    def test_restore_sets_the_domain_before_configure_module(self):
        steps = sorted(path.name for path in (ACTIONS / "restore-module").iterdir() if path.is_file())
        self.assertLess(steps.index("20copyenv"), steps.index("70configure_module"))
        self.assertIn("    'USER_DOMAIN',\n", (ACTIONS / "restore-module" / "20copyenv").read_text())
        self.assertIn('"user_domain": old_envs["USER_DOMAIN"]',
                      (ACTIONS / "restore-module" / "70configure_module").read_text())

    def test_clone_and_import_do_not_run_configure_module(self):
        for action in ("clone-module", "import-module"):
            for path in (ACTIONS / action).iterdir():
                if path.is_file():
                    self.assertNotIn("configure-module", path.read_text(), path)


if __name__ == "__main__":
    unittest.main()
