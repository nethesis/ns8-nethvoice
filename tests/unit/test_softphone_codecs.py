# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LIB = ROOT / 'freepbx/var/www/html/freepbx/rest/lib/libExtensions.php'
INIT = ROOT / 'mariadb/usr/local/bin/nethvoice-db-init'
SCHEMA = ROOT / 'imageroot/actions/set-softphone-codecs/validate-input.json'
DEFAULT = 'opus,g722,ulaw,alaw,h264,vp8'
VALID = ['alaw,h264,vp8', 'ulaw', 'h264,g722,opus,vp8', 'alaw,ulaw', DEFAULT]
# g729, gsm and vp9 are missing in the web client, NethLink or the mobile app
INVALID = ['h264,vp8', 'g729', 'gsm,h264', 'alaw,vp9', 'ALAW', 'alaw, vp8', 'alaw,,vp8', 'alaw,',
           'speex', "alaw'; DROP TABLE sip; --", 'alaw\nvp8']


def schema_pattern():
    return json.loads(SCHEMA.read_text())['properties']['softphone_codecs']['pattern']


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
        for value in VALID + ['']:
            self.assertTrue(validator.is_valid({'softphone_codecs': value}), value)
        for value in INVALID:
            self.assertFalse(validator.is_valid({'softphone_codecs': value}), value)
        self.assertFalse(validator.is_valid({}))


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
