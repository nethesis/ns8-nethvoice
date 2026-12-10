# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LIB = ROOT / 'freepbx/var/www/html/freepbx/rest/lib/libExtensions.php'
INIT = ROOT / 'mariadb/usr/local/bin/nethvoice-db-init'
SCHEMA = ROOT / 'imageroot/actions/set-softphone-codecs/validate-input.json'
ACTION = ROOT / 'imageroot/actions/set-softphone-codecs/20apply'
ADMIN_TABLE = ROOT / 'mariadb/docker-entrypoint-initdb.d/10_asterisk.admin-schema.sql'
DEFAULT = 'opus,g722,ulaw,alaw,h264,vp8'
VALID = ['alaw,h264,vp8', 'ulaw', 'h264,g722,opus,vp8', 'alaw,ulaw', DEFAULT]
# g729, gsm and vp9 are missing in the web client, NethLink or the mobile app
INVALID = ['h264,vp8', 'g729', 'gsm,h264', 'alaw,vp9', 'ALAW', 'alaw, vp8', 'alaw,,vp8', 'alaw,',
           'speex', "alaw'; DROP TABLE sip; --", 'alaw\nvp8']
# Valid codecs, 64 and 84 characters: admin.value is VARCHAR(80)
LONGEST = ','.join(['alaw'] * 13)
TOO_LONG = 'vp8,' * 4 + ','.join(['alaw'] * 10) + ',ulaw,alaw,ulaw,vp8'


def schema_pattern():
    return json.loads(SCHEMA.read_text())['properties']['softphone_codecs']['pattern']


def schema_max_length():
    return json.loads(SCHEMA.read_text())['properties']['softphone_codecs']['maxLength']


class SoftphoneCodecsSchemaTest(unittest.TestCase):
    def test_pattern_compiles_in_go(self):
        # NS8 validates with gojsonschema, i.e. Go regexp (RE2): no lookaround,
        # backreferences, possessive or atomic groups
        pattern = schema_pattern()
        for construct in ['(?=', '(?!', '(?<=', '(?<!', '(?>', '*+', '++', '?+']:
            self.assertNotIn(construct, pattern)
        self.assertIsNone(re.search(r'\\[1-9]', pattern))

    def test_db_init_applies_the_same_rule(self):
        self.assertIn(f"local pattern='{schema_pattern().removeprefix('^$|')}'", INIT.read_text())

    def test_db_init_applies_the_same_length_limit(self):
        self.assertIn(f'local max_length={schema_max_length()}\n', INIT.read_text())

    def test_length_limit_fits_the_admin_table(self):
        value = re.search(r'`value` varchar\((\d+)\)', ADMIN_TABLE.read_text())
        self.assertLessEqual(schema_max_length(), int(value.group(1)))
        self.assertEqual(len(LONGEST), schema_max_length())
        self.assertGreater(len(TOO_LONG), int(value.group(1)))
        pattern = re.compile(schema_pattern())
        self.assertIsNotNone(pattern.search(LONGEST))
        self.assertIsNotNone(pattern.search(TOO_LONG))

    def test_accepts_known_codecs_with_an_audio_codec_or_empty(self):
        pattern = re.compile(schema_pattern())
        for value in VALID + ['']:
            with self.subTest(value=value):
                self.assertIsNotNone(pattern.search(value))

    def test_rejects_what_some_softphone_cannot_use(self):
        pattern = re.compile(schema_pattern())
        for value in INVALID:
            with self.subTest(value=value):
                self.assertIsNone(pattern.search(value))

    def test_schema_validation(self):
        try:
            from jsonschema import Draft7Validator
        except ImportError:
            self.skipTest('jsonschema is required')
        validator = Draft7Validator(json.loads(SCHEMA.read_text()))
        for value in VALID + ['', LONGEST]:
            self.assertTrue(validator.is_valid({'softphone_codecs': value}), value)
        for value in INVALID + [LONGEST + ',vp8', TOO_LONG]:
            self.assertFalse(validator.is_valid({'softphone_codecs': value}), value)
        self.assertFalse(validator.is_valid({}))


class StubbedCommandTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.calls = self.root / 'calls'
        self.env = dict(os.environ, PATH=str(self.root) + ':' + os.environ['PATH'], TEST_CALLS=str(self.calls))

    def stub(self, name, script):
        command = self.root / name
        command.write_text('#!/bin/bash\n' + script)
        command.chmod(0o755)

    def run_script(self, path, *args, **env):
        result = subprocess.run(['bash', str(path), *args], env=dict(self.env, **env),
                                input='', capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        return self.calls.read_text() if self.calls.exists() else '', result.stderr


class SoftphoneCodecsDbInitTest(StubbedCommandTest):
    def apply(self, value):
        self.stub('mariadb', 'cat >> "$TEST_CALLS"\n')
        self.calls.unlink(missing_ok=True)
        return self.run_script(INIT, '--socket', '--softphone-codecs',
                               MARIADB_ROOT_PASSWORD='test', NETHVOICE_SOFTPHONE_CODECS=value)

    def test_longest_valid_list_is_stored(self):
        calls, stderr = self.apply(LONGEST)
        self.assertIn(f"VALUES ('softphone_codecs', '{LONGEST}');", calls)
        self.assertIn(f"SET s.data = '{LONGEST}'", calls)
        self.assertEqual(stderr, '')

    def test_too_long_list_keeps_the_default(self):
        for value in [LONGEST + ',vp8', TOO_LONG]:
            with self.subTest(value=value):
                calls, stderr = self.apply(value)
                self.assertIn(f"VALUES ('softphone_codecs', '{DEFAULT}');", calls)
                self.assertIn(f"SET s.data = '{DEFAULT}'", calls)
                self.assertNotIn(value, calls)
                self.assertIn('Invalid NETHVOICE_SOFTPHONE_CODECS (longer than 64 characters)', stderr)


class SoftphoneCodecsActionTest(StubbedCommandTest):
    def test_reloads_freepbx_as_asterisk(self):
        self.stub('runagent', 'echo "runagent $*" >> "$TEST_CALLS"\n')
        self.stub('systemctl', 'echo "systemctl $*" >> "$TEST_CALLS"\n')
        self.stub('podman', 'echo "podman $*" >> "$TEST_CALLS"\n')
        calls, _ = self.run_script(ACTION)
        self.assertEqual(calls.splitlines(), [
            'runagent mysql-update-postprocess --softphone-codecs',
            'systemctl --user --quiet is-active freepbx',
            'podman exec --user asterisk freepbx fwconsole reload',
        ])

    def test_stopped_freepbx_is_not_reloaded(self):
        self.stub('runagent', 'true\n')
        self.stub('systemctl', 'exit 3\n')
        self.stub('podman', 'echo "podman $*" >> "$TEST_CALLS"\n')
        calls, _ = self.run_script(ACTION)
        self.assertEqual(calls, '')


@unittest.skipUnless(shutil.which('php'), 'PHP CLI is required')
class SoftphoneCodecsLibraryTest(unittest.TestCase):
    def codecs(self, row=None):
        script = '''
class FreePBX {
    static function Database() {
        $db = new PDO('sqlite::memory:');
        $db->exec('CREATE TABLE admin (variable TEXT PRIMARY KEY, value TEXT)');
        if ($GLOBALS['argv'][2] !== '-') {
            $db->prepare('INSERT INTO admin VALUES (?, ?)')->execute(['softphone_codecs', $GLOBALS['argv'][2]]);
        }
        return $db;
    }
}
include $argv[1];
echo getSoftphoneCodecs();
'''
        result = subprocess.run(['php', '-r', script, str(LIB), '-' if row is None else row],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def test_default_until_db_init_stores_the_list(self):
        self.assertEqual(self.codecs(), DEFAULT)
        self.assertEqual(self.codecs(''), DEFAULT)

    def test_stored_list_is_used(self):
        self.assertEqual(self.codecs('alaw,h264,vp8'), 'alaw,h264,vp8')

    def test_every_softphone_device_uses_the_stored_list(self):
        source = LIB.read_text()
        self.assertEqual(source.count('setExtensionCodecs($extension, getSoftphoneCodecs());'), 3)
        self.assertEqual(source.count('NETHVOICE_CODECS_SOFTPHONE'), 2)


if __name__ == '__main__':
    unittest.main()
