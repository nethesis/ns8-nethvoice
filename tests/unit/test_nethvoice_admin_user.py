#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import io
import shutil
import subprocess
import json
import os
import tempfile
import time
import types
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from event_test_utils import load_script


ROOT = Path(__file__).resolve().parents[2] / "imageroot"
CONFIGURE = ROOT / "actions" / "configure-module"


class EntryNotFound(Exception):
    pass


class FakeDirectory:
    """Directory of the user domains, with case-insensitive lookups as LDAP does."""

    def __init__(self, domains):
        self.domains = domains
        self.lookups = []

    def modules(self):
        ldapproxy = types.ModuleType("agent.ldapproxy")
        ldapclient = types.ModuleType("agent.ldapclient")
        directory = self

        class Ldapproxy:
            def get_domain(self, domain):
                if domain not in directory.domains:
                    return None
                return {"domain": domain, "schema": "rfc2307", "hidden_users": [], "hidden_groups": [],
                        "host": "127.0.0.1", "port": 20000, "bind_dn": "cn=ldapservice", "bind_password": "s3cr3t",
                        "base_dn": "dc=example,dc=org"}

        class Client:
            def __init__(self, domain):
                self.domain = domain

            def get_user(self, user):
                directory.lookups.append((self.domain, user))
                for name in directory.domains[self.domain]:
                    if name.lower() == user.lower():
                        return {"user": name, "display_name": "", "groups": [], "locked": False}
                raise EntryNotFound()

        class Ldapclient:
            @staticmethod
            def factory(**kwargs):
                return Client(kwargs["domain"])

        ldapproxy.Ldapproxy = Ldapproxy
        ldapclient.Ldapclient = Ldapclient
        ldapclient.LdapclientEntryNotFound = EntryNotFound
        return {"agent.ldapproxy": ldapproxy, "agent.ldapclient": ldapclient}


def fake_agent():
    agent = types.ModuleType("agent")
    agent.set_env = mock.Mock()
    agent.unset_env = mock.Mock()
    agent.set_status = mock.Mock()
    agent.set_weight = mock.Mock()
    agent.read_envfile = lambda path: {}
    agent.write_envfile = mock.Mock()
    agent.bind_user_domains = mock.Mock()
    agent.get_route = lambda name: {}
    agent.SD_ERR = "<3>"
    return agent


class FakePodman:
    """subprocess.run of the module for the freepbx container: its
    NETHVOICE_ADMIN_USER (None when it is not running), the revoked
    administrator marker of the pbx-admins volume and adminRevoke.php, which
    writes the marker only for the administrator of the running container
    (see freepbx/var/www/html/freepbx/rest/lib/adminRevoke.php)."""

    def __init__(self, running=None, marker=None, revoke_exit=0, service="active"):
        self.running = running
        self.marker = marker
        self.revoke_exit = revoke_exit
        # systemctl --user is-active freepbx.service
        self.service = service
        self.calls = []

    def __call__(self, command, **kwargs):
        done = lambda code=0, out="": subprocess.CompletedProcess(command, code, stdout=out, stderr="")
        if command[:2] == ["systemctl", "--user"]:
            return done(0 if self.service == "active" else 3, self.service + "\n")
        self.calls.append(command)
        if command[:3] == ["podman", "container", "inspect"]:
            return done(0, "true\n") if self.running is not None else done(125)
        if command[:3] == ["podman", "exec", "freepbx"] and command[3] == "sh":
            return done(0, self.running) if self.running is not None else done(125)
        if command[:3] == ["podman", "exec", "freepbx"] and command[-2].endswith("adminRevoke.php"):
            argument = command[-1]
            if argument == "--clear":
                self.marker = None
            elif self.running and argument.lower() == self.running.lower() and self.revoke_exit != 3:
                self.marker = self.running
            return done(self.revoke_exit)
        if command[:3] == ["podman", "volume", "inspect"]:
            return done(0, "/volumes/pbx-admins/_data\n")
        if command[:3] == ["podman", "unshare", "cat"]:
            return done(0, json.dumps({"username": self.marker})) if self.marker else done(1)
        if command[:3] == ["podman", "unshare", "rm"]:
            self.marker = None
            return done()
        raise AssertionError(f"unexpected command {command}")

    def revokes(self):
        return [command[-1] for command in self.calls if command[-2].endswith("adminRevoke.php")]

    def restart(self, configured):
        """FreePBX restarts with the configured value; the PHP side then
        removes a marker that names someone else (nethvoiceAdministratorOf)."""
        self.running = configured
        self.administrator()

    def administrator(self):
        """The administrator the REST API sees (nethvoiceAdministratorOf)."""
        if not self.running:
            return ""
        if self.marker is None:
            return self.running
        if self.marker.lower() == self.running.lower():
            return ""
        self.marker = None
        return self.running


DIRECTORY = {
    "ad.example.org": ["Mario.Rossi", "administrator", "Guest", "anna@ad.example.org", "Support-Desk", "Luca..Bianchi"],
    "ldap.example.org": ["giulia"],
}


class AdminUserTestCase(unittest.TestCase):
    def setUp(self):
        self.agent = fake_agent()
        self.directory = FakeDirectory(DIRECTORY)
        self.fakes = {"agent": self.agent, **self.directory.modules()}
        with mock.patch.dict("sys.modules", self.fakes):
            self.module = load_script("nethvoice_admin_user", ROOT / "pypkg" / "nethvoice_admin_user.py", {})
        patcher = mock.patch.dict("sys.modules", self.fakes)
        patcher.start()
        self.addCleanup(patcher.stop)
        # freepbx is stopped unless a test starts it
        self.podman = FakePodman()
        podman = mock.patch("subprocess.run", self.podman)
        podman.start()
        self.addCleanup(podman.stop)

    def environ(self, admin_user=None, domain="ad.example.org"):
        environ = {"USER_DOMAIN": domain}
        if admin_user is not None:
            environ["NETHVOICE_ADMIN_USER"] = admin_user
        return environ


class ResolveTest(AdminUserTestCase):
    def resolve(self, request, environ):
        return self.module.resolve(request, environ)

    def error(self, request, environ):
        with self.assertRaises(self.module.AdminUserError) as raised:
            self.resolve(request, environ)
        return raised.exception.error, raised.exception.value

    def test_a_request_without_the_field_keeps_the_current_value(self):
        request = {"user_domain": "ad.example.org"}
        self.assertIsNone(self.resolve(request, self.environ("Mario.Rossi")))
        self.assertIsNone(self.resolve(request, self.environ()))
        self.assertEqual(self.directory.lookups, [])

    def test_the_directory_case_is_stored(self):
        request = {"user_domain": "ad.example.org", "admin_user": " mario.rossi "}
        self.assertEqual(self.resolve(request, self.environ()), "Mario.Rossi")
        self.assertEqual(self.directory.lookups, [("ad.example.org", "mario.rossi")])

    def test_an_unknown_user_is_refused(self):
        request = {"user_domain": "ad.example.org", "admin_user": "giulia"}
        self.assertEqual(self.error(request, self.environ()), ("admin_user_not_found", "giulia"))

    def test_the_administrator_can_be_changed(self):
        request = {"user_domain": "ad.example.org", "admin_user": "administrator"}
        self.assertEqual(self.resolve(request, self.environ("Mario.Rossi")), "administrator")

    def test_empty_is_accepted_only_while_no_administrator_is_set(self):
        request = {"user_domain": "ad.example.org", "admin_user": ""}
        self.assertEqual(self.resolve(request, self.environ()), "")
        self.assertEqual(self.resolve(request, self.environ("")), "")
        self.assertEqual(self.error(request, self.environ("Mario.Rossi")), ("admin_user_required", ""))
        self.assertEqual(self.directory.lookups, [])

    def test_a_new_domain_clears_the_administrator(self):
        moved = {"user_domain": "ldap.example.org"}
        # the Settings page does not send the field: the administrator is cleared
        self.assertEqual(self.resolve(moved, self.environ("Mario.Rossi")), "")
        self.assertEqual(self.resolve(dict(moved, admin_user=""), self.environ("Mario.Rossi")), "")
        self.assertEqual(self.directory.lookups, [])

    def test_a_new_domain_accepts_an_administrator_of_that_domain(self):
        moved = {"user_domain": "ldap.example.org"}
        self.assertEqual(self.error(dict(moved, admin_user="Mario.Rossi"), self.environ("Mario.Rossi")),
                         ("admin_user_not_found", "Mario.Rossi"))
        self.assertEqual(self.resolve(dict(moved, admin_user="GIULIA"), self.environ("Mario.Rossi")), "giulia")
        self.assertEqual(self.directory.lookups[-1], ("ldap.example.org", "GIULIA"))

    def test_a_new_domain_without_administrator_needs_nothing(self):
        self.assertIsNone(self.resolve({"user_domain": "ldap.example.org"}, self.environ()))
        self.assertIsNone(self.resolve({"user_domain": "ldap.example.org"}, self.environ("")))

    def test_the_first_configuration_has_no_current_domain(self):
        environ = {}
        self.assertIsNone(self.resolve({"user_domain": "ad.example.org"}, environ))
        self.assertEqual(self.resolve({"user_domain": "ad.example.org", "admin_user": "administrator"}, environ),
                         "administrator")

    def test_names_the_two_factor_service_cannot_store_or_reserved_are_refused(self):
        for name in ("guest", "GUEST", "admin", "krbtgt", "ldapservice", "support-desk", "Support-x",
                     "anna@ad.example.org", "luca..bianchi", ".mario", "a b", "x" * 191):
            request = {"user_domain": "ad.example.org", "admin_user": name}
            self.assertEqual(self.error(request, self.environ()), ("admin_user_invalid", name), name)
        # refused before asking the directory
        self.assertEqual(self.directory.lookups, [])

    def test_the_builtin_administrator_can_be_the_nethvoice_administrator(self):
        request = {"user_domain": "ad.example.org", "admin_user": "Administrator"}
        self.assertEqual(self.resolve(request, self.environ()), "administrator")

    def test_the_rule_matches_the_rest_api(self):
        source = (ROOT.parent / "freepbx" / "var" / "www" / "html" / "freepbx" / "rest" / "lib" / "libAdminStore.php").read_text()
        self.assertIn("const ADMIN_USERNAME_PATTERN = '/^" + self.module.ADMIN_USER_PATTERN.pattern + "$/D';", source)
        self.assertIn("const ADMIN_RESERVED_NAMES = [" + ", ".join("'%s'" % name for name in self.module.ADMIN_USER_RESERVED) + "];", source)
        self.assertIn("const ADMIN_RESERVED_PREFIX = '%s';" % self.module.ADMIN_USER_RESERVED_PREFIX, source)
        self.assertIn("!str_contains($username, '..')", source)

    def test_an_unknown_domain_has_no_users(self):
        request = {"user_domain": "missing.example.org", "admin_user": "giulia"}
        self.assertEqual(self.error(request, {}), ("admin_user_not_found", "giulia"))


class ConfigureStepsTest(AdminUserTestCase):
    def run_step(self, step, request, environ):
        output = io.StringIO()
        modules = {"agent": self.agent, "nethvoice_admin_user": self.module}
        with mock.patch.dict(os.environ, environ, clear=True), \
                mock.patch("sys.stdin", io.StringIO(json.dumps(request))), redirect_stdout(output):
            try:
                load_script(step, CONFIGURE / step, modules)
            except SystemExit as exit:
                return exit.code, output.getvalue()
        return 0, output.getvalue()

    def test_steps_are_executable_and_ordered(self):
        steps = sorted(path.name for path in CONFIGURE.iterdir() if path.is_file() and os.access(path, os.X_OK))
        self.assertIn("12validate_admin_user", steps)
        # stored by 50users next to the user domain, not by an earlier step
        self.assertNotIn("23admin_user", steps)
        # validated before routes and environment changes
        self.assertLess(steps.index("12validate_admin_user"), steps.index("15configure_main_routes"))
        self.assertLess(steps.index("50users"), steps.index("80start_services"))

    def test_validation_failure_uses_the_standard_output(self):
        code, output = self.run_step("12validate_admin_user", {"user_domain": "ad.example.org", "admin_user": "nobody"},
                                     self.environ())
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(output), [{"field": "admin_user", "parameter": "admin_user", "value": "nobody",
                                               "error": "admin_user_not_found"}])
        self.agent.set_status.assert_called_once_with("validation-failed")
        self.agent.set_env.assert_not_called()

    def test_validation_refuses_an_invalid_name(self):
        code, output = self.run_step("12validate_admin_user", {"user_domain": "ad.example.org", "admin_user": "anna@ad.example.org"},
                                     self.environ())
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(output)[0]["error"], "admin_user_invalid")

    def test_the_error_is_translated(self):
        for lang in ("en", "it"):
            strings = json.loads((ROOT.parent / "ui" / "public" / "i18n" / lang / "translation.json").read_text())
            self.assertTrue(strings["settings"]["admin_user_invalid"], lang)

    def test_validation_refuses_clearing_the_administrator(self):
        code, output = self.run_step("12validate_admin_user", {"user_domain": "ad.example.org", "admin_user": ""},
                                     self.environ("Mario.Rossi"))
        self.assertEqual(code, 2)
        self.assertEqual(json.loads(output)[0]["error"], "admin_user_required")

    def test_validation_passes_silently(self):
        self.assertEqual(self.run_step("12validate_admin_user", {"user_domain": "ad.example.org", "admin_user": "MARIO.ROSSI"},
                                       self.environ()), (0, ""))
        self.agent.set_status.assert_not_called()

    def test_the_administrator_is_stored_with_the_directory_case(self):
        self.assertEqual(self.run_step("50users", {"user_domain": "ad.example.org", "admin_user": "MARIO.ROSSI"},
                                       self.environ()), (0, ""))
        self.agent.set_env.assert_any_call("NETHVOICE_ADMIN_USER", "Mario.Rossi")

    def test_the_administrator_is_stored_right_before_the_user_domain(self):
        self.run_step("50users", {"user_domain": "ad.example.org", "admin_user": "MARIO.ROSSI"}, self.environ())
        names = [call.args[0] for call in self.agent.set_env.call_args_list]
        self.assertEqual(names[:2], ["NETHVOICE_ADMIN_USER", "USER_DOMAIN"])

    def test_nothing_is_stored_when_nothing_changes(self):
        self.run_step("50users", {"user_domain": "ad.example.org"}, self.environ("Mario.Rossi"))
        self.run_step("50users", {"user_domain": "ad.example.org", "admin_user": "mario.rossi"},
                      self.environ("Mario.Rossi"))
        self.run_step("50users", {"user_domain": "ad.example.org", "admin_user": ""}, self.environ())
        self.assertNotIn("NETHVOICE_ADMIN_USER", [call.args[0] for call in self.agent.set_env.call_args_list])
        self.agent.unset_env.assert_not_called()
        self.assertEqual(self.podman.revokes(), [])

    def test_a_new_domain_removes_the_administrator_before_the_domain(self):
        code, output = self.run_step("12validate_admin_user", {"user_domain": "ldap.example.org"}, self.environ("Mario.Rossi"))
        self.assertEqual((code, output), (0, ""))
        manager = mock.Mock()
        manager.attach_mock(self.agent.set_env, "set_env")
        manager.attach_mock(self.agent.unset_env, "unset_env")
        self.run_step("50users", {"user_domain": "ldap.example.org"}, self.environ("Mario.Rossi"))
        self.assertEqual(manager.mock_calls[:2], [mock.call.unset_env("NETHVOICE_ADMIN_USER"),
                                                  mock.call.set_env("USER_DOMAIN", "ldap.example.org")])
        self.assertNotIn("NETHVOICE_ADMIN_USER", [call.args[0] for call in self.agent.set_env.call_args_list])

    def test_a_new_domain_revokes_the_running_administrator(self):
        self.podman.running = "Mario.Rossi"
        self.run_step("50users", {"user_domain": "ldap.example.org"}, self.environ("Mario.Rossi"))
        self.assertEqual(self.podman.revokes(), ["Mario.Rossi"])
        self.assertEqual(self.podman.marker, "Mario.Rossi")
        self.agent.unset_env.assert_called_once_with("NETHVOICE_ADMIN_USER")

    def test_a_failed_revocation_changes_nothing(self):
        self.podman.running = "Mario.Rossi"
        self.podman.revoke_exit = 1
        code, output = self.run_step("50users", {"user_domain": "ldap.example.org"}, self.environ("Mario.Rossi"))
        self.assertEqual((code, json.loads(output)), (1, {"error": "previous_admin_not_revoked"}))
        self.agent.unset_env.assert_not_called()
        # the user domain is not changed either: Save can be repeated
        self.agent.set_env.assert_not_called()

    def test_a_new_domain_without_administrator_removes_nothing(self):
        self.run_step("50users", {"user_domain": "ldap.example.org"}, self.environ())
        self.agent.unset_env.assert_not_called()
        self.assertNotIn("NETHVOICE_ADMIN_USER", [call.args[0] for call in self.agent.set_env.call_args_list])

    def test_freepbx_is_restarted_by_configure_and_receives_the_variable(self):
        self.assertIn("freepbx.service", (CONFIGURE / "80start_services").read_text().split("try-restart", 1)[0])
        self.assertIn("    --env=NETHVOICE* \\\n", (ROOT / "systemd" / "user" / "freepbx.service").read_text())


class ConfigurationLifecycleTest(unittest.TestCase):
    def get_configuration(self, environ, podman):
        agent = fake_agent()
        user_domain = types.ModuleType("nethvoice_user_domain")
        user_domain.in_use = lambda module_id: {}
        with mock.patch.dict("sys.modules", {"agent": agent}):
            admin_user = load_script("nethvoice_admin_user", ROOT / "pypkg" / "nethvoice_admin_user.py", {})
        output = io.StringIO()
        with mock.patch.dict(os.environ, dict(environ, MODULE_ID="nethvoice1"), clear=True), \
                mock.patch("subprocess.run", podman), redirect_stdout(output):
            load_script("get_configuration", ROOT / "actions" / "get-configuration" / "20read",
                        {"agent": agent, "nethvoice_user_domain": user_domain, "nethvoice_admin_user": admin_user})
        return json.loads(output.getvalue())

    def test_get_configuration_returns_the_administrator(self):
        for environ, expected in (({}, ""), ({"NETHVOICE_ADMIN_USER": "Mario.Rossi"}, "Mario.Rossi")):
            self.assertEqual(self.get_configuration(environ, FakePodman())["admin_user"], expected)
        schema = json.loads((ROOT / "actions" / "get-configuration" / "validate-output.json").read_text())
        self.assertEqual(schema["properties"]["admin_user"]["type"], "string")
        self.assertEqual(schema["properties"]["admin_user_applied"]["type"], "boolean")

    def test_admin_user_applied_compares_with_the_running_freepbx(self):
        configured = {"NETHVOICE_ADMIN_USER": "Mario.Rossi"}
        for running, expected in (("Mario.Rossi", True), ("administrator", False), ("", False), (None, False)):
            podman = FakePodman(running=running)
            self.assertIs(self.get_configuration(configured, podman)["admin_user_applied"], expected, running)
            # one podman exec, no inspect: get-configuration stays fast
            self.assertEqual(len(podman.calls), 1)
        self.assertIs(self.get_configuration({}, FakePodman(running=""))["admin_user_applied"], True)

    def test_freepbx_running_tells_a_stopped_freepbx_from_a_pending_restart(self):
        schema = json.loads((ROOT / "actions" / "get-configuration" / "validate-output.json").read_text())
        self.assertEqual(schema["properties"]["freepbx_running"]["type"], "boolean")
        configured = {"NETHVOICE_ADMIN_USER": "Mario.Rossi"}
        for service, expected in (("active", True), ("activating", True), ("deactivating", True),
                                  ("inactive", False), ("failed", False), ("unknown", False)):
            config = self.get_configuration(configured, FakePodman(running="administrator", service=service))
            self.assertIs(config["freepbx_running"], expected, service)
            self.assertIs(config["admin_user_applied"], False)

    def test_a_slow_or_failing_podman_does_not_fail_get_configuration(self):
        def slow(command, **kwargs):
            self.assertLessEqual(kwargs["timeout"], 5)
            raise subprocess.TimeoutExpired(command, kwargs["timeout"])

        def missing(command, **kwargs):
            raise FileNotFoundError("podman")

        for podman in (slow, missing):
            config = self.get_configuration({"NETHVOICE_ADMIN_USER": "Mario.Rossi"}, podman)
            self.assertIs(config["admin_user_applied"], False)
            self.assertIs(config["freepbx_running"], False)

    def test_configure_module_accepts_the_field(self):
        schema = json.loads((CONFIGURE / "validate-input.json").read_text())
        self.assertEqual(schema["properties"]["admin_user"]["type"], "string")
        self.assertNotIn("admin_user", schema["required"])

    def test_restore_keeps_and_clone_does_not_drop_the_administrator(self):
        self.assertIn("    'NETHVOICE_ADMIN_USER',\n", (ROOT / "actions" / "restore-module" / "20copyenv").read_text())
        # restore reconfigures without admin_user: configure-module keeps the restored value
        self.assertNotIn("admin_user", (ROOT / "actions" / "restore-module" / "70configure_module").read_text())
        self.assertNotIn("unset_env('NETHVOICE_ADMIN_USER')", (ROOT / "actions" / "clone-module" / "30clean_env").read_text())


SET_ADMIN_USER = ROOT / "actions" / "set-admin-user"
RESET_TWO_FACTOR = ROOT / "actions" / "reset-admin-two-factor"


class SetAdminUserActionTest(AdminUserTestCase):
    def run_step(self, request, environ):
        output = io.StringIO()
        modules = {"agent": self.agent, "nethvoice_admin_user": self.module}
        with mock.patch.dict(os.environ, environ, clear=True), \
                mock.patch("sys.stdin", io.StringIO(json.dumps(request))), redirect_stdout(output):
            try:
                load_script("set_admin_user", SET_ADMIN_USER / "20set_admin_user", modules)
            except SystemExit as exit:
                return exit.code, output.getvalue()
        return 0, output.getvalue()

    def test_the_input_requires_a_username(self):
        schema = json.loads((SET_ADMIN_USER / "validate-input.json").read_text())
        self.assertEqual(schema["required"], ["admin_user"])
        self.assertEqual(schema["properties"]["admin_user"], {**schema["properties"]["admin_user"], "type": "string", "minLength": 1})

    def test_steps_are_executable_and_ordered(self):
        steps = sorted(path.name for path in SET_ADMIN_USER.iterdir() if path.is_file() and os.access(path, os.X_OK))
        self.assertEqual(steps, ["20set_admin_user", "80restart_freepbx"])

    def test_the_administrator_is_stored_with_the_directory_case(self):
        self.assertEqual(self.run_step({"admin_user": " MARIO.ROSSI "}, self.environ()), (0, ""))
        self.agent.set_env.assert_called_once_with("NETHVOICE_ADMIN_USER", "Mario.Rossi")

    def test_the_administrator_can_be_changed(self):
        self.assertEqual(self.run_step({"admin_user": "administrator"}, self.environ("Mario.Rossi")), (0, ""))
        self.agent.set_env.assert_called_once_with("NETHVOICE_ADMIN_USER", "administrator")

    def test_the_same_administrator_changes_nothing(self):
        self.assertEqual(self.run_step({"admin_user": "mario.rossi"}, self.environ("Mario.Rossi")), (0, ""))
        self.agent.set_env.assert_not_called()

    def test_errors_use_the_standard_validation_output(self):
        for name, error in (("giulia", "admin_user_not_found"), ("nobody", "admin_user_not_found"),
                            ("guest", "admin_user_invalid"), ("anna@ad.example.org", "admin_user_invalid"),
                            ("  ", "admin_user_required")):
            self.agent.set_status.reset_mock()
            code, output = self.run_step({"admin_user": name}, self.environ())
            self.assertEqual(code, 2, name)
            self.assertEqual(json.loads(output), [{"field": "admin_user", "parameter": "admin_user",
                                                   "value": name.strip(), "error": error}])
            self.agent.set_status.assert_called_once_with("validation-failed")
        self.agent.set_env.assert_not_called()

    def test_the_user_must_belong_to_the_current_domain(self):
        self.assertEqual(self.run_step({"admin_user": "giulia"}, self.environ(domain="ldap.example.org")), (0, ""))
        self.agent.set_env.assert_called_once_with("NETHVOICE_ADMIN_USER", "giulia")
        code, output = self.run_step({"admin_user": "giulia"}, {})
        self.assertEqual((code, json.loads(output)[0]["error"]), (2, "admin_user_not_found"))

    def test_the_input_accepts_only_the_username(self):
        schema = json.loads((SET_ADMIN_USER / "validate-input.json").read_text())
        self.assertIs(schema["additionalProperties"], False)

    def test_the_running_administrator_is_revoked_before_the_change(self):
        self.podman.running = "Mario.Rossi"
        revoked_at_store = []
        self.agent.set_env.side_effect = lambda *args: revoked_at_store.extend(self.podman.revokes())
        with mock.patch("sys.stderr", io.StringIO()):
            self.assertEqual(self.run_step({"admin_user": "administrator"}, self.environ("Mario.Rossi")), (0, ""))
        self.agent.set_env.assert_called_once_with("NETHVOICE_ADMIN_USER", "administrator")
        self.assertEqual(revoked_at_store, ["Mario.Rossi"])

    def test_a_failed_revocation_stores_nothing_and_explains(self):
        self.podman.running = "Mario.Rossi"
        for exit_code in (1, 3):
            self.podman.revoke_exit = exit_code
            errors = io.StringIO()
            with mock.patch("sys.stderr", errors):
                code, output = self.run_step({"admin_user": "administrator"}, self.environ("Mario.Rossi"))
            self.assertEqual((code, json.loads(output)), (1, {"error": "previous_admin_not_revoked"}), exit_code)
            self.assertIn("The NethVoice administrator is not changed", errors.getvalue())
        self.agent.set_env.assert_not_called()

    def test_a_freepbx_that_cannot_be_asked_stores_nothing(self):
        def broken(command, **kwargs):
            if command[:3] == ["podman", "container", "inspect"]:
                return subprocess.CompletedProcess(command, 0, stdout="true\n", stderr="")
            return subprocess.CompletedProcess(command, 125, stdout="", stderr="no such container")

        with mock.patch("subprocess.run", broken), mock.patch("sys.stderr", io.StringIO()):
            code, output = self.run_step({"admin_user": "administrator"}, self.environ("Mario.Rossi"))
        self.assertEqual((code, json.loads(output)), (1, {"error": "freepbx_unreachable"}))
        self.agent.set_env.assert_not_called()


class RevocationSequenceTest(AdminUserTestCase):
    """The administrator changes while the restart that applies it is pending,
    with FreePBX running (FakePodman.running) or stopped (None). The marker
    of adminRevoke.php must keep the replaced administrator out, and never
    lock out the configured one once FreePBX runs with it."""

    def change(self, new):
        environ = {"NETHVOICE_ADMIN_USER": self.configured}
        with mock.patch("sys.stderr", io.StringIO()), redirect_stdout(io.StringIO()):
            self.assertTrue(self.module.store(new, environ, self.agent, run=self.podman))
        self.configured = new

    def setUp(self):
        super().setUp()
        self.configured = "A"
        self.podman.running = "A"

    def test_a_to_b(self):
        self.change("B")
        self.assertEqual(self.podman.revokes(), ["A"])
        # until the restart nobody is the administrator: A is out at once
        self.assertEqual(self.podman.administrator(), "")
        self.podman.restart(self.configured)
        self.assertEqual(self.podman.administrator(), "B")
        self.assertIsNone(self.podman.marker)

    def test_a_to_b_to_a_before_the_restart(self):
        self.change("B")
        self.change("A")
        self.assertEqual(self.podman.revokes(), ["A", "--clear"])
        # A is the administrator again at once, and the pending restart is
        # not needed any more (80restart_freepbx finds it applied)
        self.assertEqual(self.podman.administrator(), "A")
        self.assertEqual(self.podman.running, self.configured)

    def test_a_to_b_to_c_before_the_restart(self):
        self.change("B")
        self.change("C")
        # B never had the powers: only A is revoked, B keeps its own grants
        self.assertEqual(self.podman.revokes(), ["A", "A"])
        self.podman.restart(self.configured)
        self.assertEqual(self.podman.administrator(), "C")

    def test_a_to_b_after_the_restart_then_back_to_a(self):
        self.change("B")
        self.podman.restart(self.configured)
        self.change("A")
        self.assertEqual(self.podman.revokes(), ["A", "B"])
        self.assertEqual(self.podman.administrator(), "")
        self.podman.restart(self.configured)
        self.assertEqual(self.podman.administrator(), "A")

    def test_a_cleared_by_a_user_domain_change(self):
        self.change("")
        self.assertEqual(self.podman.revokes(), ["A"])
        self.agent.unset_env.assert_called_once_with("NETHVOICE_ADMIN_USER")
        self.podman.restart(self.configured)
        # NETHVOICE_ADMIN_USER is empty: the PHP side keeps the marker A
        self.assertEqual(self.podman.marker, "A")
        # A user of the new domain with the same name becomes administrator
        self.change("A")
        self.assertEqual(self.podman.revokes(), ["A", "--clear"])
        self.podman.restart(self.configured)
        self.assertEqual(self.podman.administrator(), "A")

    def test_a_marker_left_while_freepbx_was_stopped(self):
        self.change("B")
        self.podman.running = None  # stopped before the restart applied B
        self.change("A")
        # nothing to revoke, but the marker A would lock A out at the next start
        self.assertEqual(self.podman.revokes(), ["A"])
        self.assertIsNone(self.podman.marker)
        self.podman.restart(self.configured)
        self.assertEqual(self.podman.administrator(), "A")

    def test_a_stopped_freepbx_keeps_a_marker_of_someone_else(self):
        self.change("B")
        self.podman.running = None
        self.change("C")
        self.assertEqual(self.podman.marker, "A")
        self.podman.restart(self.configured)
        self.assertEqual(self.podman.administrator(), "C")
        self.assertIsNone(self.podman.marker)

    def test_the_marker_names_are_compared_without_case(self):
        self.change("B")
        self.podman.running = None
        self.change("a")
        self.assertIsNone(self.podman.marker)


FAKE_FLOCK = """#!/usr/bin/env python3
import fcntl, sys
fcntl.flock(int(sys.argv[-1]), fcntl.LOCK_EX)
"""


class RestartFreepbxStepTest(unittest.TestCase):
    """80restart_freepbx with fake systemctl, podman, sleep and restart helper.

    unit: states returned by systemctl is-active, one per call, the last one
    repeated. running: NETHVOICE_ADMIN_USER of the container, None when podman
    exec fails. during_wait: shell run by the restart helper, to change the
    container or the environment while the step waits for no active calls."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.bin = self.dir / "bin"
        self.state = self.dir / "state"
        self.bin.mkdir()
        self.state.mkdir()
        self.log = self.dir / "log"
        self.log.touch()
        log, d = self.log, self.dir
        fakes = {
            "systemctl": f'''echo "systemctl $*" >> {log}
if [[ "$*" == *is-active* ]]; then
    state=$(head -n 1 {d}/unit)
    [[ $(wc -l < {d}/unit) -gt 1 ]] && sed -i.bak 1d {d}/unit
    echo "$state"; [[ "$state" == active ]]; exit
fi
if [[ "$*" == *try-restart* ]]; then
    sed -n 's/^NETHVOICE_ADMIN_USER=//p' {d}/state/environment > {d}/running
fi''',
            "podman": f'''echo "podman $*" >> {log}
[[ -f {d}/running ]] || exit 125
printf %s "$(cat {d}/running)"''',
            "restart-services-when-convenient": f'''echo "restart $* begin" >> {log}
[[ -f {d}/during_wait ]] && bash {d}/during_wait
echo "restart $* end" >> {log}''',
            "sleep": "exit 0",
        }
        if not shutil.which("flock"):
            fakes["flock"] = FAKE_FLOCK
        for name, body in fakes.items():
            path = self.bin / name
            path.write_text(body if body.startswith("#!") else "#!/bin/bash\n" + body + "\n")
            path.chmod(0o755)

    def configure(self, unit, running, configured, during_wait=None):
        (self.dir / "unit").write_text("\n".join(unit) + "\n")
        if running is not None:
            (self.dir / "running").write_text(running)
        (self.state / "environment").write_text(f"MODULE_ID=nethvoice1\nNETHVOICE_ADMIN_USER={configured}\n")
        self.configured = configured
        if during_wait:
            (self.dir / "during_wait").write_text(during_wait)

    def start_step(self):
        env = {"PATH": f"{self.bin}:/usr/bin:/bin", "AGENT_STATE_DIR": str(self.state),
               "NETHVOICE_ADMIN_USER": self.configured}
        return subprocess.Popen(["bash", str(SET_ADMIN_USER / "80restart_freepbx")], env=env,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)

    def run_step(self, *args, **kwargs):
        self.configure(*args, **kwargs)
        process = self.start_step()
        output, _ = process.communicate(timeout=60)
        return process.returncode, self.log.read_text(), output

    def test_a_changed_administrator_restarts_freepbx_when_convenient(self):
        code, log, _ = self.run_step(["active"], "Mario.Rossi", "administrator")
        self.assertEqual(code, 0)
        self.assertIn("restart --wait-calls freepbx.service begin\n", log)
        self.assertTrue(log.rstrip().endswith("systemctl --user try-restart freepbx.service"), log)

    def test_an_unreadable_container_is_restarted(self):
        code, log, _ = self.run_step(["active"], None, "administrator")
        self.assertEqual(code, 0)
        self.assertIn("try-restart freepbx.service", log)

    def test_an_applied_administrator_restarts_nothing(self):
        code, log, _ = self.run_step(["active"], "Mario.Rossi", "Mario.Rossi")
        self.assertEqual(code, 0)
        self.assertNotIn("restart", log)

    def test_a_stopped_freepbx_is_left_alone(self):
        for state in ("inactive", "failed", "deactivating"):
            self.log.write_text("")
            code, log, output = self.run_step([state], None, "Mario.Rossi")
            self.assertEqual(code, 0)
            self.assertNotIn("restart", log)
            self.assertNotIn("podman", log)
            self.assertIn("applied at its next start", output)

    def test_a_starting_freepbx_is_awaited_then_restarted_with_the_new_value(self):
        # the container started with the old environment: is-active is true
        # only at the end of the start, the change must not be lost
        code, log, _ = self.run_step(["activating", "activating", "active"], "Mario.Rossi", "administrator")
        self.assertEqual(code, 0)
        self.assertEqual(log.count("is-active"), 4)
        self.assertIn("try-restart freepbx.service", log)

    def test_a_start_with_the_new_value_needs_no_restart(self):
        code, log, _ = self.run_step(["activating", "active"], "administrator", "administrator")
        self.assertEqual(code, 0)
        self.assertNotIn("restart", log)

    def test_a_start_that_fails_is_left_alone(self):
        code, log, output = self.run_step(["activating", "failed"], "Mario.Rossi", "administrator")
        self.assertEqual(code, 0)
        self.assertNotIn("restart", log)

    def test_a_restart_by_someone_else_during_the_wait_is_not_repeated(self):
        # configure-module restarts FreePBX while this step waits for calls
        code, log, output = self.run_step(["active"], "Mario.Rossi", "administrator",
                                          during_wait=f"echo administrator > {self.dir}/running")
        self.assertEqual(code, 0)
        self.assertIn("restart --wait-calls freepbx.service end", log)
        self.assertNotIn("try-restart", log)
        self.assertIn("already runs with the configured administrator", output)

    def test_the_value_configured_after_the_wait_is_compared(self):
        # A -> B, then B -> A while waiting: FreePBX already runs with A
        code, log, _ = self.run_step(["active"], "A", "B",
                                     during_wait=f"sed -i.bak s/=B$/=A/ {self.state}/environment")
        self.assertEqual(code, 0)
        self.assertNotIn("try-restart", log)

    def test_a_stop_during_the_wait_is_respected(self):
        code, log, _ = self.run_step(["active", "inactive"], "Mario.Rossi", "administrator")
        self.assertEqual(code, 0)
        self.assertNotIn("try-restart", log)

    def test_concurrent_steps_restart_once(self):
        # the first step holds the lock while it waits; the second finds the
        # value applied by the first restart
        self.configure(["active"], "Mario.Rossi", "administrator",
                       during_wait="python3 -c 'import time; time.sleep(1.5)'")
        first = self.start_step()
        time.sleep(0.5)
        second = self.start_step()
        for process in (first, second):
            process.communicate(timeout=60)
            self.assertEqual(process.returncode, 0)
        log = self.log.read_text()
        self.assertEqual(log.count("try-restart"), 1, log)
        self.assertEqual(log.count("--wait-calls freepbx.service begin"), 1, log)
        self.assertTrue((self.state / "set-admin-user.lock").exists())

    def test_the_helper_waits_for_no_active_calls(self):
        helper = (ROOT / "bin" / "restart-services-when-convenient").read_text()
        self.assertIn('core show channels', helper)
        self.assertIn('try-restart', helper)

    def test_the_wait_calls_mode_of_the_helper_never_restarts(self):
        bin_dir = self.bin
        (bin_dir / "podman").write_text(f'#!/bin/bash\necho "podman $*" >> {self.log}\necho "0 active calls"\n')
        (bin_dir / "systemctl").write_text(f'#!/bin/bash\necho "systemctl $*" >> {self.log}\n')
        env = {"PATH": f"{bin_dir}:/usr/bin:/bin"}
        helper = ROOT / "bin" / "restart-services-when-convenient"
        result = subprocess.run(["bash", str(helper), "--wait-calls", "freepbx.service"], env=env,
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0)
        self.assertNotIn("systemctl", self.log.read_text())
        # without the flag it restarts as before
        subprocess.run(["bash", str(helper), "freepbx.service"], env=env, capture_output=True, text=True)
        self.assertIn("systemctl --user try-restart freepbx.service", self.log.read_text())


class ResetAdminTwoFactorActionTest(unittest.TestCase):
    def run_step(self, active=True, code=0, stderr="", configured="Mario.Rossi"):
        agent = fake_agent()
        calls = []

        def run(command, **kwargs):
            calls.append(command)
            if command[0] == "systemctl":
                return subprocess.CompletedProcess(command, 0 if active else 3)
            return subprocess.CompletedProcess(command, code, stdout=None, stderr=stderr)

        errors = io.StringIO()
        output = io.StringIO()
        environ = {"NETHVOICE_ADMIN_USER": configured} if configured is not None else {}
        with mock.patch("subprocess.run", run), mock.patch("sys.stderr", errors), \
                mock.patch.dict(os.environ, environ, clear=True), redirect_stdout(output):
            try:
                load_script("reset_two_factor", RESET_TWO_FACTOR / "20reset", {"agent": agent})
                exit_code = 0
            except SystemExit as exit:
                exit_code = exit.code
        result = json.loads(output.getvalue()) if output.getvalue() else None
        return exit_code, errors.getvalue(), calls, result

    def test_the_script_runs_as_asterisk_in_freepbx_for_the_configured_administrator(self):
        code, _, calls, result = self.run_step()
        self.assertEqual((code, result), (0, None))
        self.assertEqual(calls[-1], ["podman", "exec", "freepbx", "/usr/sbin/runuser", "-u", "asterisk", "--", "php",
                                     "/var/www/html/freepbx/rest/lib/adminTwoFactorReset.php", "Mario.Rossi"])
        self.assertTrue((ROOT.parent / "freepbx" / "var" / "www" / "html" / "freepbx" / "rest" / "lib" / "adminTwoFactorReset.php").exists())

    def test_exit_codes_become_error_codes(self):
        for exit_code, error in ((2, "no_administrator"), (3, "two_factor_unavailable"),
                                 (4, "administrator_pending_restart"), (255, "reset_failed")):
            code, errors, _, result = self.run_step(code=exit_code, stderr="php said something\n")
            self.assertEqual((code, result), (1, {"error": error}), exit_code)
            # the explanation is the last stderr line, after the output of the script
            self.assertIn("php said something", errors)
            self.assertTrue(errors.rstrip().splitlines()[-1].startswith("<3>"), errors)
        self.assertIn("exit code 255", errors)

    def test_the_php_exit_codes_are_the_expected_ones(self):
        source = (ROOT.parent / "freepbx" / "var" / "www" / "html" / "freepbx" / "rest" / "lib" / "adminTwoFactorReset.php").read_text()
        for name, value in (("no_administrator", 2), ("two_factor_unavailable", 3), ("administrator_changed", 4)):
            self.assertIn(f"'{name}' => {value},", source)

    def test_no_configured_administrator_fails_before_freepbx(self):
        for configured in (None, ""):
            code, _, calls, result = self.run_step(configured=configured)
            self.assertEqual((code, result, calls), (1, {"error": "no_administrator"}, []))

    def test_a_stopped_freepbx_fails_cleanly(self):
        code, errors, calls, result = self.run_step(active=False)
        self.assertEqual((code, result), (1, {"error": "freepbx_not_running"}))
        self.assertIn("FreePBX is not running", errors)
        self.assertEqual(len(calls), 1)

    def test_the_input_is_empty(self):
        schema = json.loads((RESET_TWO_FACTOR / "validate-input.json").read_text())
        self.assertEqual((schema["type"], schema["additionalProperties"]), ("object", False))
        self.assertTrue(os.access(RESET_TWO_FACTOR / "20reset", os.X_OK))

    def test_the_ui_translates_every_error_code(self):
        source = (RESET_TWO_FACTOR / "20reset").read_text() + (ROOT / "pypkg" / "nethvoice_admin_user.py").read_text()
        codes = {"no_administrator", "two_factor_unavailable", "administrator_pending_restart", "freepbx_not_running",
                 "previous_admin_not_revoked", "marker_not_cleared", "freepbx_unreachable"}
        for code in codes:
            self.assertIn(f"'{code}'", source)
        for lang in ("en", "it"):
            strings = json.loads((ROOT.parent / "ui" / "public" / "i18n" / lang / "translation.json").read_text())
            for code in codes:
                self.assertTrue(strings["settings"].get("admin_error_" + code), (lang, code))


class AdminTwoFactorKeyTest(AdminUserTestCase):
    """NETHVOICE_ADMIN_TWO_FACTOR_KEY encrypts two-factor.json of the pbx-admins
    volume (freepbx/var/www/html/freepbx/rest/lib/libTwoFactor.php)."""

    def test_the_key_is_generated_at_create_update_and_restore(self):
        create = (ROOT / "actions" / "create-module" / "05setenvs").read_text()
        self.assertIn('"NETHVOICE_ADMIN_TWO_FACTOR_KEY": gen_password(),', create)
        update = (ROOT / "update-module.d" / "10env").read_text()
        self.assertIn("if not passwordsfile.get('NETHVOICE_ADMIN_TWO_FACTOR_KEY'):", update)
        self.assertLess(update.index("'NETHVOICE_ADMIN_TWO_FACTOR_KEY'] = gen_password()"),
                        update.rindex("agent.write_envfile('passwords.env', passwordsfile)"))
        # restore keeps the key of the backup (passwords.env is in the backup) and adds it only when missing
        restore = (ROOT / "actions" / "restore-module" / "70configure_module").read_text()
        self.assertIn("'NETHVOICE_ADMIN_TWO_FACTOR_KEY'):", restore)
        self.assertIn("state/passwords.env", (ROOT / "etc" / "state-include.conf").read_text())
        self.assertIn("volumes/pbx-admins", (ROOT / "etc" / "state-include.conf").read_text())
        self.assertIn("--env-file=%E/state/passwords.env", (ROOT / "systemd" / "user" / "freepbx.service").read_text())

    def test_a_clone_gets_a_new_key_and_drops_the_two_factor_file(self):
        create = (ROOT / "actions" / "create-module" / "05setenvs").read_text()
        clone = create[create.index("if '--clone' in sys.argv:"):]
        self.assertNotIn("NETHVOICE_ADMIN_TWO_FACTOR_KEY", clone)
        self.assertIn("nethvoice_admin_user.remove_two_factor_file()",
                      (ROOT / "actions" / "clone-module" / "30clean_env").read_text())
        self.module.remove_two_factor_file()
        self.assertEqual(self.podman.calls[-1], ["podman", "unshare", "rm", "-f", "/volumes/pbx-admins/_data/two-factor.json"])

    def test_a_clone_without_the_volume_has_nothing_to_remove(self):
        run = mock.Mock(return_value=subprocess.CompletedProcess([], 125, stdout="", stderr="no such volume"))
        self.module.remove_two_factor_file(run)
        self.assertEqual(run.call_count, 1)

    def test_a_file_that_stays_fails_the_clone(self):
        def run(command, **kwargs):
            if command[:3] == ["podman", "volume", "inspect"]:
                return subprocess.CompletedProcess(command, 0, stdout="/v/_data\n", stderr="")
            return subprocess.CompletedProcess(command, 1, stdout="", stderr="permission denied")
        with self.assertRaisesRegex(RuntimeError, "permission denied"):
            self.module.remove_two_factor_file(run)


class PermissionsStorageTest(unittest.TestCase):
    def test_permissions_volume_is_private_to_freepbx_and_backed_up(self):
        mount = "--volume=pbx-admins:/var/lib/nethvoice/admins:z"
        units = {path.name: path.read_text() for path in (ROOT / "systemd" / "user").iterdir() if path.is_file()}
        self.assertEqual([name for name, text in units.items() if "pbx-admins" in text], ["freepbx.service"])
        self.assertIn(mount, units["freepbx.service"])
        # restore mounts the volumes listed here; clone and transfer copy every existing volume
        self.assertIn("volumes/pbx-admins\n", (ROOT / "etc" / "state-include.conf").read_text())

    def test_entrypoint_restricts_the_permissions_directory(self):
        entrypoint = (ROOT.parent / "freepbx" / "entrypoint.sh").read_text()
        self.assertIn("chown -R asterisk:asterisk /var/lib/nethvoice/admins\n", entrypoint)
        self.assertIn("chmod 0700 /var/lib/nethvoice/admins\n", entrypoint)

    def test_group_prefix_is_gone(self):
        self.assertIn("agent.unset_env('NETHVOICE_ADMIN_GROUP_PREFIX')", (ROOT / "update-module.d" / "10env").read_text())
        for path in ("actions/set-admin-group-prefix", "bin/configure-admin-group-prefix", "pypkg/admin_group_prefix.py"):
            self.assertFalse((ROOT / path).exists(), path)


if __name__ == "__main__":
    unittest.main()
