# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
from pathlib import Path
import subprocess
import unittest

TEST = Path(__file__).with_name('test_cti_history_refresh.cjs')


def node_strips_types():
    # module.stripTypeScriptTypes: Node.js 22.13 / 23.2 and later
    result = subprocess.run(
        ['node', '-e', 'process.exit(typeof require("node:module").stripTypeScriptTypes === "function" ? 0 : 1)'],
        capture_output=True)
    return result.returncode == 0


class CtiHistoryRefreshTest(unittest.TestCase):
    @unittest.skipUnless(node_strips_types(), 'Node.js cannot strip TypeScript types')
    def test_node_suite(self):
        result = subprocess.run(['node', str(TEST)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
