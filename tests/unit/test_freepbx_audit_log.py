#!/usr/bin/env python3
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later

import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SERVICE = ROOT / "imageroot" / "systemd" / "user" / "freepbx.service"
INDEX = ROOT / "freepbx" / "var" / "www" / "html" / "freepbx" / "rest" / "index.php"


class FreepbxAuditLogTest(unittest.TestCase):
    def test_container_receives_the_module_id(self):
        self.assertIn("--env=MODULE_ID \\\n", SERVICE.read_text())

    def test_container_output_keeps_the_journald_default(self):
        service = SERVICE.read_text()
        self.assertNotIn("--log-driver", service)
        self.assertNotIn("--log-opt", service)

    def test_rest_bootstrap_wraps_authentication_and_captures_after_routing(self):
        index = INDEX.read_text()
        order = [
            "require('lib/AuthMiddleware.php');",
            "require('lib/AuditLog.php');",
            "$auditLog = new AuditLogMiddleware();",
            "$app->add(new PermissionMiddleware(",
            "$app->add($auditLog->capture());",
            "$app->addRoutingMiddleware();",
            "$app->add(new AuthMiddleware(",
            "$app->add($auditLog);",
            "$app->addErrorMiddleware(",
        ]
        positions = [index.find(marker) for marker in order]
        self.assertNotIn(-1, positions)
        self.assertEqual(positions, sorted(positions))
        for marker in order[2:-1]:
            self.assertEqual(index.count(marker), 1, marker)


if __name__ == "__main__":
    unittest.main()
