#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import json
import re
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


def admins_file(*usernames):
    return json.dumps({"version": 1, "domain": "example.org", "admins": {
        username: {"permissions": ["users"], "read_only": False, "two_factor_required": False} for username in usernames
    }})


class UsersByOriginTest(unittest.TestCase):
    ROWS = [
        "anna\tui", "bruno\tcsv", "carla\tcsv_legacy", "dario\tlegacy_wizard",
        "elena\texisting", "fabio\tunknown", "gino\tsomething", "Boss\tui", "helper\tcsv",
    ]

    def test_splits_users_with_access_from_the_others(self):
        result = usage.users_by_origin(self.ROWS, admins_file("helper", "nobody"), "boss")
        self.assertEqual(result, {
            "nethvoice_users_by_origin": {
                "normal": {"ui": 1, "csv": 1, "csv_legacy": 1, "legacy_wizard": 1, "existing": 1, "unknown": 2},
                "admin": {"ui": 1, "csv": 1, "csv_legacy": 0, "legacy_wizard": 0, "existing": 0, "unknown": 0},
            },
            "nethvoice_admin_users_count": 2,
        })

    def test_without_administrators(self):
        result = usage.users_by_origin(["anna\tui", "malformed"], "", "")
        self.assertEqual(result["nethvoice_admin_users_count"], 0)
        self.assertEqual(sum(result["nethvoice_users_by_origin"]["normal"].values()), 1)

    def test_never_reports_usernames(self):
        output = json.dumps(usage.users_by_origin(["secret.person\tui", "201\tcsv"], admins_file("secret.person"), "the.boss"))
        self.assertNotIn("secret.person", output)
        self.assertNotIn("the.boss", output)
        self.assertNotIn("201", output)

    def test_counts_only_users_with_an_extension(self):
        self.assertIn("NOT IN ('', 'none')", usage.USERS_ORIGIN_QUERY)


NO_SURFACE = {"cti": False, "admin_ui": False, "reports": False, "nethlink": False, "mobile_app": False}


class RebrandingTest(unittest.TestCase):
    def test_stock_values_are_not_a_rebranding(self):
        env = {
            "BRAND_NAME": "NethVoice", "NETHCTI_UI_PRODUCT_NAME": "NethVoice CTI", "WIZARD_BRAND_NAME": "NethVoice",
            "REPORTS_UI_APP_NAME": "NethVoice Reports", "REPORTS_UI_BRAND_NAME": "NethVoice", "LOGIN_LOGO_URL": "",
            "NETHCTI_UI_COMPANY_NAME": "Nethesis", "NETHCTI_UI_COMPANY_URL": "https://www.nethesis.it/",
            "NETHCTI_UI_MOBILE_APP_REBRANDING": "false",
        }
        self.assertEqual(usage.rebranding(env), {"nethvoice_rebranding_active": False, "nethvoice_rebranding_surfaces": NO_SURFACE})
        self.assertEqual(usage.rebranding({})["nethvoice_rebranding_surfaces"], NO_SURFACE)

    def test_each_surface_on_its_own(self):
        cases = {
            "cti": {"NAVBAR_LOGO_DARK_URL": "https://brand.example.org/dark.svg"},
            "admin_ui": {"WIZARD_LOGO_LIGHT_URL": "https://brand.example.org/light.svg"},
            "reports": {"REPORTS_UI_APP_NAME": "Example Reports"},
            "nethlink": {"NETHCTI_UI_COMPANY_URL": "https://www.example.org/"},
            "mobile_app": {"NETHCTI_UI_MOBILE_APP_REBRANDING": "true"},
        }
        for surface, env in cases.items():
            result = usage.rebranding(env)
            self.assertTrue(result["nethvoice_rebranding_active"], surface)
            self.assertEqual(result["nethvoice_rebranding_surfaces"], dict(NO_SURFACE, **{surface: True}))

    def test_the_admin_interfaces_show_the_values_of_the_cti_when_they_have_none(self):
        surfaces = usage.rebranding({"LOGIN_LOGO_URL": "https://brand.example.org/logo.svg"})["nethvoice_rebranding_surfaces"]
        self.assertEqual(surfaces, dict(NO_SURFACE, cti=True, admin_ui=True))
        surfaces = usage.rebranding({"LOGIN_LOGO_URL": "https://brand.example.org/logo.svg", "WIZARD_LOGIN_LOGO_URL": "",
                                     "FREEPBX_ADMIN_LOGO_URL": ""})["nethvoice_rebranding_surfaces"]
        self.assertEqual(surfaces, dict(NO_SURFACE, cti=True))
        self.assertEqual(usage.rebranding({"BRAND_NAME": "Example Voice"})["nethvoice_rebranding_surfaces"],
                         dict(NO_SURFACE, cti=True, admin_ui=True))

    def test_never_reports_brand_names_or_addresses(self):
        output = json.dumps(usage.rebranding({"BRAND_NAME": "Example Voice", "LOGIN_LOGO_URL": "https://brand.example.org/logo.svg",
                                              "NETHCTI_UI_COMPANY_NAME": "Example Ltd"}))
        self.assertNotIn("Example", output)
        self.assertNotIn("example.org", output)


class MobileAppTest(unittest.TestCase):
    def test_counts_users_with_the_app_and_with_calls(self):
        self.assertEqual(usage.mobile_app(["5", "2"]), {
            "nethvoice_mobile_app_users_count": 5,
            "nethvoice_mobile_app_users_with_calls_last_14d": 2,
        })

    def test_reads_the_calls_of_the_last_14_days_only_through_the_date_index(self):
        query = usage.mobile_app_query("asterisk", "asteriskcdrdb")
        self.assertEqual(query.count("c.calldate >= NOW() - INTERVAL 14 DAY"), 2)
        self.assertEqual(query.count("FROM `asteriskcdrdb`.cdr c WHERE c.calldate"), 2)
        self.assertIn("type = 'mobile'", query)


class UpdateTablesTest(unittest.TestCase):
    UPDATE = (Path(__file__).resolve().parents[2] / "freepbx" / "initdb.d" / "update.php").read_text()

    def table(self, name):
        match = re.search(r'\$db->exec\("CREATE TABLE IF NOT EXISTS `asterisk`\.`' + name + r'` \((.*?)\) ENGINE=InnoDB', self.UPDATE, re.S)
        self.assertIsNotNone(match, name)
        return re.findall(r"^\s*`(\w+)`", match.group(1), re.M)

    def test_every_start_creates_the_tables_of_the_usage_facts(self):
        self.assertEqual(self.table("rest_legacy_wizard_usage"), ["username", "used_at"])
        self.assertEqual(self.table("rest_setup_completion"), ["id", "completed_by", "completed_at"])
        self.assertEqual(self.table("rest_users_origin"), ["username", "origin", "created_at"])


if __name__ == "__main__":
    unittest.main()
