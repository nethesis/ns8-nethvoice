#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import json
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "imageroot" / "pypkg"))

import nethvoice_admin_facts as facts  # noqa: E402


def admins_file(entries, domain="example.org"):
    return json.dumps({"version": 1, "domain": domain, "admins": entries})


def two_factor_file(users, domain="example.org"):
    return json.dumps({"version": 1, "domain": domain, "users": {
        user: {"secret": "encrypted", "enabled": enabled, "recovery": []} for user, enabled in users.items()
    }})


def entry(permissions, read_only=False, two_factor_required=False):
    return {"permissions": permissions, "read_only": read_only, "two_factor_required": two_factor_required}


class SummarizeTest(unittest.TestCase):
    def test_counts_access_levels_sections_and_second_factors(self):
        admins = admins_file({
            "anna": entry(["full_access"], two_factor_required=True),
            "bob": entry(["users"]),
            "carl": entry(["users", "phones"], read_only=True),
            "dora": entry(["full_access"], read_only=True),
        })
        second = two_factor_file({"administrator": True, "anna": True, "bob": False, "former": True})

        result = facts.summarize(admins, second, "Administrator")

        self.assertEqual(result, {
            "nethvoice_admin_ui_enabled": True,
            "nethvoice_admins_count": 4,
            "nethvoice_admins_by_access": {"administrator": 1, "limited": 1, "read_only": 2},
            "nethvoice_admins_by_section": {"phones": 1, "users": 2},
            "nethvoice_admins_two_factor_required_count": 2,
            "nethvoice_admins_two_factor_enabled_count": 2,
        })

    def test_never_reports_names_or_secrets(self):
        admins = admins_file({"secret.person": entry(["users"])})
        second = two_factor_file({"secret.person": True})

        output = json.dumps(facts.summarize(admins, second, "the.boss"))

        self.assertNotIn("secret.person", output)
        self.assertNotIn("the.boss", output)
        self.assertNotIn("encrypted", output)

    def test_without_administrator_nor_files(self):
        self.assertEqual(facts.summarize("", "", ""), {
            "nethvoice_admin_ui_enabled": False,
            "nethvoice_admins_count": 0,
            "nethvoice_admins_by_access": {"administrator": 0, "limited": 0, "read_only": 0},
            "nethvoice_admins_by_section": {},
            "nethvoice_admins_two_factor_required_count": 0,
            "nethvoice_admins_two_factor_enabled_count": 0,
        })

    def test_ignores_an_entry_of_the_administrator_and_a_foreign_two_factor_file(self):
        admins = admins_file({"boss": entry(["users"])})
        second = two_factor_file({"boss": True}, domain="other.org")

        result = facts.summarize(admins, second, "boss")

        self.assertEqual(result["nethvoice_admins_count"], 0)
        self.assertEqual(result["nethvoice_admins_two_factor_enabled_count"], 0)
        self.assertEqual(result["nethvoice_admins_two_factor_required_count"], 1)

    def test_refuses_an_unknown_format(self):
        with self.assertRaises(ValueError):
            facts.summarize(json.dumps({"users": []}), "", "boss")


class ReadFileTest(unittest.TestCase):
    def test_reads_from_the_freepbx_container(self):
        calls = []

        def run(command, **kwargs):
            calls.append(command)
            return subprocess.CompletedProcess(command, 0, stdout="{}", stderr="")

        self.assertEqual(facts.read_file("admins.json", run=run), "{}")
        self.assertEqual(calls[0][:3], ["podman", "exec", "freepbx"])
        self.assertEqual(calls[0][-1], "/var/lib/nethvoice/admins/admins.json")

    def test_fails_when_the_container_cannot_be_asked(self):
        def run(command, **kwargs):
            return subprocess.CompletedProcess(command, 125, stdout="", stderr="no such container")

        with self.assertRaises(RuntimeError):
            facts.read_file("admins.json", run=run)


if __name__ == "__main__":
    unittest.main()
