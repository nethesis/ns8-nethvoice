# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
import json
import os
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LIB = ROOT / 'freepbx/var/www/html/freepbx/rest/lib/libExtensions.php'
SCHEMA = ROOT / 'imageroot/actions/set-softphone-codecs/validate-input.json'
DEFAULT = 'opus,g722,ulaw,alaw,h264,vp8'
VALID = ['alaw,h264,vp8', 'g729', 'ulaw,alaw', 'g722,opus,vp9', DEFAULT]
INVALID = ['h264,vp8', 'ALAW', 'alaw, vp8', 'alaw,,vp8', 'alaw,', 'speex', 'all',
           "alaw'; DROP TABLE sip; --", 'alaw\nvp8']


class SoftphoneCodecsSchemaTest(unittest.TestCase):
    def setUp(self):
        try:
            from jsonschema import Draft7Validator
        except ImportError:
            self.skipTest('jsonschema is required')
        self.validator = Draft7Validator(json.loads(SCHEMA.read_text()))

    def test_accepts_known_codecs_with_an_audio_codec_or_empty(self):
        for value in VALID + ['']:
            with self.subTest(value=value):
                self.assertTrue(self.validator.is_valid({'softphone_codecs': value}))

    def test_rejects_what_the_consumers_would_ignore(self):
        for value in INVALID:
            with self.subTest(value=value):
                self.assertFalse(self.validator.is_valid({'softphone_codecs': value}))
        self.assertFalse(self.validator.is_valid({}))


@unittest.skipUnless(shutil.which('php'), 'PHP CLI is required')
class SoftphoneCodecsLibraryTest(unittest.TestCase):
    def codecs(self, value=None):
        env = dict(os.environ)
        env.pop('NETHVOICE_SOFTPHONE_CODECS', None)
        if value is not None:
            env['NETHVOICE_SOFTPHONE_CODECS'] = value
        result = subprocess.run(['php', '-r', 'include $argv[1]; echo getSoftphoneCodecs();', str(LIB)],
                                env=env, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout, result.stderr

    def test_default_without_setting(self):
        self.assertEqual(self.codecs(), (DEFAULT, ''))
        self.assertEqual(self.codecs(''), (DEFAULT, ''))

    def test_setting_replaces_the_default(self):
        for value in VALID:
            with self.subTest(value=value):
                self.assertEqual(self.codecs(value), (value, ''))

    def test_invalid_setting_keeps_the_default(self):
        for value in INVALID:
            with self.subTest(value=value):
                codecs, log = self.codecs(value)
                self.assertEqual(codecs, DEFAULT)
                self.assertIn('Invalid NETHVOICE_SOFTPHONE_CODECS', log)

    def test_every_softphone_device_uses_the_setting(self):
        source = LIB.read_text()
        self.assertEqual(source.count('setExtensionCodecs($extension, getSoftphoneCodecs());'), 3)
        self.assertEqual(source.count('NETHVOICE_CODECS_SOFTPHONE'), 3)


if __name__ == '__main__':
    unittest.main()
