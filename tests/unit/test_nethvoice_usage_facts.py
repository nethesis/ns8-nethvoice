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


if __name__ == "__main__":
    unittest.main()
