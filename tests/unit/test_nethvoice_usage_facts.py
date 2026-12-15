#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "imageroot" / "pypkg"))

import nethvoice_usage_facts as usage  # noqa: E402


class LegacyWizardTest(unittest.TestCase):
    def test_counts_accounts_and_days_since_the_last_use(self):
        self.assertEqual(usage.legacy_wizard(["2", "3"]), {
            "nethvoice_legacy_wizard_active_last_30d": 2,
            "nethvoice_legacy_wizard_last_used_days_ago": 3,
        })

    def test_never_used(self):
        self.assertEqual(usage.legacy_wizard(["0", "NULL"]), {
            "nethvoice_legacy_wizard_active_last_30d": 0,
            "nethvoice_legacy_wizard_last_used_days_ago": None,
        })

    def test_reads_only_counts_and_reports_no_account(self):
        self.assertNotIn("username", usage.LEGACY_WIZARD_QUERY.split("FROM")[0])
        self.assertNotIn("admin", json.dumps(usage.legacy_wizard(["1", "0"])).replace("nethvoice_", ""))


class SetupTest(unittest.TestCase):
    def test_not_started(self):
        self.assertEqual(usage.setup("0\tNULL\tNULL\tNULL"), {
            "nethvoice_setup_completed": False,
            "nethvoice_setup_completed_by": None,
            "nethvoice_setup_step": None,
        })

    def test_in_progress_reports_the_step(self):
        self.assertEqual(usage.setup("1\t4\ttrue\tNULL"), {
            "nethvoice_setup_completed": False,
            "nethvoice_setup_completed_by": None,
            "nethvoice_setup_step": 4,
        })
        self.assertEqual(usage.setup("1\t0\t1\tNULL")["nethvoice_setup_step"], 0)

    def test_completed_by_each_interface(self):
        for interface in ("new_ui", "legacy_wizard"):
            self.assertEqual(usage.setup(f"1\t13\tfalse\t{interface}"), {
                "nethvoice_setup_completed": True,
                "nethvoice_setup_completed_by": interface,
                "nethvoice_setup_step": None,
            })

    def test_completed_before_the_interface_was_recorded(self):
        self.assertEqual(usage.setup("1\t13\tfalse\tNULL")["nethvoice_setup_completed_by"], "unknown")
        self.assertEqual(usage.setup("1\t13\tfalse\tsomething")["nethvoice_setup_completed_by"], "unknown")

    def test_a_row_without_status_is_completed_as_for_the_new_interface(self):
        self.assertTrue(usage.setup("1\t0\tNULL\tNULL")["nethvoice_setup_completed"])


if __name__ == "__main__":
    unittest.main()
