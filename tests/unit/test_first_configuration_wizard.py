# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
from pathlib import Path
import subprocess
import unittest

TEST = Path(__file__).with_name('test_first_configuration_wizard.cjs')


class FirstConfigurationWizardTest(unittest.TestCase):
    def test_node_suite(self):
        result = subprocess.run(['node', str(TEST)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
