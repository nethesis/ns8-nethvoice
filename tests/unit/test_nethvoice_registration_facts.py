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

import nethvoice_registration_facts as registration  # noqa: E402

FIXTURES = Path(__file__).resolve().parent / "fixtures"
REGISTRATIONS = (FIXTURES / "pjsip_registrations_sample.txt").read_text()
CONTACTS_RL1 = (FIXTURES / "pjsip_contacts_rl1.txt").read_text()
CONTACTS_HERON = (FIXTURES / "pjsip_contacts_heron.txt").read_text()
PHONE_CONTACTS = """
  Contact:  <Aor/ContactUri..............................> <Hash....> <Status> <RTT(ms)..>
==========================================================================================

  Contact:  91201/sip:91201@192.0.2.50:5060                1111111111 Avail         12.000
  Contact:  91202/sip:91202@192.0.2.51:5060                2222222222 Unavail          nan
  Contact:  91203/sip:91203@192.0.2.52:5060                3333333333 NonQual          nan
  Contact:  91203/sip:91203@192.0.2.53:5060                4444444444 Unavail          nan
  Contact:  201/sip:201@192.0.2.54:5060                    5555555555 Avail          1.000

Objects found: 5
"""


class TrunksRegistrationTest(unittest.TestCase):
    def test_counts_the_states_of_the_registrations(self):
        self.assertEqual(registration.trunks_registration(REGISTRATIONS), {
            "nethvoice_trunks_registration": {"registered": 2, "rejected": 1, "other": 2},
        })

    def test_without_registrations(self):
        self.assertEqual(registration.parse_registrations("No objects found.\n"), {"registered": 0, "rejected": 0, "other": 0})
        self.assertEqual(registration.parse_registrations(""), {"registered": 0, "rejected": 0, "other": 0})

    def test_never_reports_trunk_names_or_addresses(self):
        output = json.dumps(registration.trunks_registration(REGISTRATIONS))
        for secret in ("NvTest", "Example", "192.0.2", "sip"):
            self.assertNotIn(secret, output)


class PhysicalPhonesTest(unittest.TestCase):
    def test_a_phone_is_registered_with_a_reachable_contact(self):
        self.assertEqual(registration.physical_phones(["91201", "91202", "91203", "91204", ""], PHONE_CONTACTS), {
            "nethvoice_physical_phones_count": 4,
            "nethvoice_physical_phones_registered": 2,
        })

    def test_captured_outputs(self):
        self.assertEqual(registration.physical_phones(["91201", "201"], CONTACTS_RL1)["nethvoice_physical_phones_registered"], 1)
        self.assertEqual(registration.physical_phones(["201"], CONTACTS_HERON)["nethvoice_physical_phones_registered"], 1)
        self.assertEqual(registration.physical_phones(["NvTestIp", "Retel GNR"], CONTACTS_RL1 + CONTACTS_HERON)["nethvoice_physical_phones_registered"], 1)

    def test_without_phones(self):
        self.assertEqual(registration.physical_phones([], ""), {
            "nethvoice_physical_phones_count": 0,
            "nethvoice_physical_phones_registered": 0,
        })

    def test_never_reports_extensions_or_addresses(self):
        output = json.dumps(registration.physical_phones(["91201", "91202"], PHONE_CONTACTS))
        self.assertNotIn("9120", output)
        self.assertNotIn("192.0.2", output)


class AsteriskTest(unittest.TestCase):
    def test_runs_the_command_in_the_freepbx_container_with_a_timeout(self):
        calls = []

        def run(args, **kwargs):
            calls.append((args, kwargs))
            return subprocess.CompletedProcess(args, 0, stdout="out", stderr="")

        self.assertEqual(registration.asterisk("pjsip show registrations", run=run), "out")
        self.assertEqual(calls[0][0], ["podman", "exec", "freepbx", "asterisk", "-rx", "pjsip show registrations"])
        self.assertEqual(calls[0][1]["timeout"], registration.TIMEOUT)
        self.assertTrue(calls[0][1]["check"])


if __name__ == "__main__":
    unittest.main()
