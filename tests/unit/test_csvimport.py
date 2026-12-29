# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later

import base64
import json
import os
import shutil
import subprocess
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


LIB = Path(__file__).resolve().parents[2] / "freepbx/var/www/html/freepbx/rest/lib"
IMPORTER = LIB / "csvimport.php"


class FakeUsersAdmin(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        server = self.server
        handler = self.path.rsplit("/", 1)[-1]
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        server.calls.append(handler)
        if handler == "add-user":
            server.users.add(body["user"])
            self.reply(500, "")
        elif handler == "list-users":
            self.reply(200, json.dumps({"status": "success", "users": [{"user": user} for user in sorted(server.users)]}))
        elif handler == "remove-user":
            server.users.discard(body["user"])
            self.reply(200, json.dumps({"status": "success"}))
        else:
            self.reply(403, json.dumps({"status": "failure", "message": "forbidden"}))

    def reply(self, status, body):
        data = body.encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


@unittest.skipUnless(shutil.which("php"), "PHP CLI is required")
class CsvImportTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.synced = self.root / "synced"
        self.lookup = self.root / "lookup"
        self.status = self.root / "csvimport.code"
        # Keep the real importer flow, replacing only container dependencies.
        # An existing LDAP user must still be synchronized before its local ID
        # is available. The shell delay exposes an accidentally backgrounded sync.
        (self.root / "libUsers.php").write_text('''<?php
function getToken() { return 'test-token'; }
function getUserPortalUrl() { return (string) getenv('TEST_PORTAL_URL'); }
function setUserPortalCurlDefaults($ch, $headers = array()) {
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_TIMEOUT, 5);
}
function generateRandomPassword() { return 'Generated-42!'; }
function userExistence($username, $token) { return getenv('TEST_NEW') !== '1'; }
function getAllUsers($all = 'true', $batched = false) { return array(); }
function communityUsersLimit() { return 8; }
function getUserID($username) {
    touch(getenv('TEST_LOOKUP'));
    return file_exists(getenv('TEST_SYNCED')) ? 42 : null;
}
function triggerMiddlewareProfilesReload() {}
''')
        for name in ("libExtensions.php", "libCTI.php", "libMiddleware.php", "libMigration.php", "libCTIGroups.php", "libUserLimits.php"):
            (self.root / name).write_text("<?php\n")
        (self.root / "libCTIDomainGroups.php").write_text(
            "<?php\nfunction ctiDomainGroupsSync() { file_put_contents(getenv('TEST_SYNCED') . '.groups', file_exists(getenv('TEST_SYNCED')) ? 'after' : 'before'); return true; }\n"
        )
        for name in ("libCsvImport.php", "libUsageFacts.php", "libAdminStore.php", "libSections.php"):
            shutil.copy(LIB / name, self.root / name)
        sync = self.root / "fwconsole"
        sync.write_text('''#!/bin/sh
[ "$*" = "userman --syncall --force --lock-timeout=60" ] || exit 99
sleep 0.2
if [ "${TEST_SYNC_EXIT:-0}" -ne 0 ]; then
    exit "$TEST_SYNC_EXIT"
fi
touch "$TEST_SYNCED"
''')
        sync.chmod(0o755)
        retrieve = self.root / "retrieveHelper.sh"
        retrieve.write_text("#!/bin/sh\nexit 0\n")
        retrieve.chmod(0o755)
        (self.root / "libUsersAdmin.php").write_text(
            (LIB / "libUsersAdmin.php").read_text()
            .replace("/usr/bin/fwconsole", str(sync))
            .replace("/var/run/nethvoice/", str(self.root) + "/")
        )
        self.script = self.root / "csvimport.php"
        self.script.write_text(
            IMPORTER.read_text()
            .replace("/var/www/html/freepbx/rest/lib/", str(self.root) + "/")
            .replace("/usr/bin/fwconsole", str(sync))
            .replace("/var/run/nethvoice/csvimport.code", str(self.status))
        )

    def run_import(self, sync_exit="0", csv=b"csvtest,CSV test user\n", **environment):
        payload = base64.b64encode(csv).decode()
        result = subprocess.run(
            ["php", str(self.script), payload],
            env=dict(os.environ, TEST_SYNCED=str(self.synced),
                     TEST_LOOKUP=str(self.lookup), TEST_SYNC_EXIT=sync_exit, **environment),
            capture_output=True, text=True, timeout=10,
        )
        return result, json.loads(self.status.read_text())

    def users_admin(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), FakeUsersAdmin)
        server.calls = []
        server.users = set()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server, f"http://127.0.0.1:{server.server_address[1]}/api"

    def test_import_waits_for_user_sync_before_looking_up_local_id(self):
        result, status = self.run_import()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(self.lookup.exists())
        self.assertEqual((self.root / "synced.groups").read_text(), "after")
        self.assertEqual(status, {"exitcode": 0, "errors": "", "progress": 100})

    def test_failed_sync_stops_import_and_records_error(self):
        result, status = self.run_import(sync_exit="7")
        self.assertEqual(result.returncode, 1)
        self.assertFalse(self.lookup.exists())
        self.assertEqual(status["exitcode"], 1)
        self.assertIn("FreePBX user synchronization failed", status["errors"])
        self.assertEqual(status["problems"], [{"code": "sync_failed"}])

    def test_weak_password_is_refused_when_the_domain_policy_cannot_be_read(self):
        server, url = self.users_admin()
        result, status = self.run_import(csv=b"qa_x,QA X,291,abc12345\n", TEST_NEW="1", TEST_PORTAL_URL=url)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["problems"], [{"code": "weak_password", "line": 1, "username": "qa_x"}])
        self.assertNotIn("add-user", server.calls)
        self.assertEqual(server.users, set())

    def test_failed_creation_removes_the_account_it_left(self):
        server, url = self.users_admin()
        result, status = self.run_import(csv=b"qa_y,QA Y,292,Strong-Pass-1\n", TEST_NEW="1", TEST_PORTAL_URL=url)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["problems"], [{"code": "create_failed", "line": 1, "username": "qa_y"}], (server.calls, result.stderr, result.stdout))
        self.assertIn("remove-user", server.calls, (server.calls, result.stderr, result.stdout))
        self.assertEqual(server.users, set())


if __name__ == "__main__":
    unittest.main()
