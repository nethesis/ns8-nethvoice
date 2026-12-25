# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
INIT = ROOT / 'mariadb/usr/local/bin/nethvoice-db-init'


class DatabasePreparationTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        mysql = self.root / 'mariadb'
        mysql.write_text('#!/bin/sh\nprintf called >> "$TEST_CALLS"\nexit 91\n')
        mysql.chmod(0o755)
        self.env = dict(os.environ, PATH=str(self.root) + ':' + os.environ['PATH'],
                        TEST_CALLS=str(self.root / 'calls'), MARIADB_ROOT_PASSWORD='test', REPORTS_PASSWORD='test')
        self.script = self.root / 'init.sh'
        self.script.write_text(INIT.read_text().replace('/docker-entrypoint-initdb.d/', str(self.root) + '/'))
        (self.root / '00_roomsdb-schema-create.sql').write_text('CREATE DATABASE IF NOT EXISTS roomsdb;')
        self.env.update({key: str(value) for key, value in {
            'ASTERISK_RTPSTART': 22000, 'ASTERISK_RTPEND': 22999,
            'ASTERISK_SIP_UDP_PORT': 23002, 'ASTERISK_IAX_PORT': 23001,
            'ASTERISK_SIP_PORT': 20132, 'ASTERISK_SIPS_PORT': 20133,
            'ASTERISK_WS_PORT': 20134, 'ASTERISK_WSS_PORT': 20135,
            'ASTMANAGERPORT': 20102, 'NETHVOICE_MARIADB_PORT': 20100,
        }.items()})

    def run_init(self, *options, **changes):
        return subprocess.run(['bash', str(self.script), *options], env=dict(self.env, **changes),
                              input='', capture_output=True, text=True)

    def test_invalid_bindings_never_reach_mysql(self):
        for value in ['', '0', '65536', '1; DROP TABLE sipsettings', '１２３']:
            with self.subTest(value=value):
                result = self.run_init(ASTERISK_SIP_UDP_PORT=value)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertFalse((self.root / 'calls').exists())

    def test_reversed_rtp_range_never_reaches_mysql(self):
        self.assertEqual(self.run_init(ASTERISK_RTPEND='21999').returncode, 2)
        self.assertFalse((self.root / 'calls').exists())

    def test_fullwidth_digits_are_rejected_in_utf8_locale(self):
        result = self.run_init(ASTERISK_SIP_UDP_PORT='１２３', LC_ALL='en_US.utf8')
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertFalse((self.root / 'calls').exists())

    def test_permission_migrations_and_catalog_refresh_require_opt_in(self):
        for sql in (ROOT / 'mariadb/docker-entrypoint-initdb.d').glob('*.sql'):
            (self.root / sql.name).write_text('-- ' + sql.name)
        (self.root / 'mariadb').write_text('''#!/bin/bash
printf '%s\\n' "$*" >> "$TEST_CALLS"
if [[ "$*" == *'-e '* ]]; then
    case "$*" in
        *'COUNT(*) FROM roomsdb.rates'*) echo 1 ;;
        *"TABLE_NAME = 'cel'"*) echo 'COLLATE utf8mb4_unicode_ci NOT NULL' ;;
        *CHARACTER_MAXIMUM_LENGTH*) echo 255 ;;
    esac
else
    cat >> "$TEST_CALLS"
fi
''')
        for options in [(), ('--migrate',), ('--socket', '--migrate')]:
            with self.subTest(options=options):
                (self.root / 'calls').unlink(missing_ok=True)
                result = self.run_init(*options, AMPDBUSER='freepbx', AMPDBPASS='test')
                self.assertEqual(result.returncode, 0, result.stderr)
                calls = (self.root / 'calls').read_text()
                for mutation in ['INSERT INTO `rest_cti_profiles_permissions`',
                                 'TRUNCATE TABLE', '50_asterisk.rest_pjsip_providers.sql',
                                 '50_asterisk.gateway_models.sql',
                                 '85_asterisk.clean_legacy_sip_nat.sql',
                                 'ALTER TABLE asteriskcdrdb.cel MODIFY COLUMN appdata '
                                 'VARCHAR(1024) COLLATE utf8mb4_unicode_ci NOT NULL',
                                 'UPDATE sip s JOIN rest_devices_phones',
                                 "WHEN 'voicecodecs' THEN",
                                 "UPDATE pjsip SET data = '90'"]:
                    self.assertEqual(mutation in calls, '--migrate' in options, mutation)
                self.assertIn('INSERT INTO sipsettings', calls)
                self.assertIn('CREATE TABLE IF NOT EXISTS `sync_status`', calls)
                stale = 'phonebook -e UPDATE `sync_status` SET `status` = "failed", `finished_at` = UTC_TIMESTAMP(), `message` = "The sync was interrupted" WHERE `status` = "running"'
                lines = calls.splitlines()
                self.assertEqual([line for line in lines if '`sync_status`' in line and 'UPDATE' in line], [line for line in lines if line.endswith(stale)])
                self.assertEqual(len([line for line in lines if line.endswith(stale)]), 1)
                self.assertLess(calls.index('CREATE TABLE IF NOT EXISTS `sync_status`'), calls.index(stale))

    def softphone_codec_calls(self, *options, **changes):
        for sql in (ROOT / 'mariadb/docker-entrypoint-initdb.d').glob('*.sql'):
            (self.root / sql.name).write_text('-- ' + sql.name)
        (self.root / 'mariadb').write_text('''#!/bin/bash
printf '%s\\n' "$*" >> "$TEST_CALLS"
if [[ "$*" == *'-e '* ]]; then
    [[ "$*" != *'COUNT(*) FROM roomsdb.rates'* ]] || echo 1
else
    cat >> "$TEST_CALLS"
fi
''')
        (self.root / 'calls').unlink(missing_ok=True)
        result = self.run_init(*options, AMPDBUSER='freepbx', AMPDBPASS='test', **changes)
        self.assertEqual(result.returncode, 0, result.stderr)
        return (self.root / 'calls').read_text(), result.stderr

    def test_softphone_codecs_setting(self):
        softphones = "SET s.data = '{}'\nWHERE s.keyword = 'allow' AND d.type IN ('webrtc','nethlink','mobile');"
        stored = "REPLACE INTO admin (variable, value) VALUES ('softphone_codecs', '{}');"
        phones = "SET s.data = 'g722,ulaw,alaw,h264,vp8'\nWHERE s.keyword = 'allow' AND (d.type IS NULL"
        calls, stderr = self.softphone_codec_calls('--migrate')
        self.assertIn(softphones.format('opus,g722,ulaw,alaw,h264,vp8'), calls)
        self.assertIn(stored.format('opus,g722,ulaw,alaw,h264,vp8'), calls)
        self.assertIn(phones, calls)
        self.assertEqual(stderr, '')
        for value in ['alaw,h264,vp8', 'ulaw', 'h264,g722,opus,vp8', 'alaw,ulaw']:
            with self.subTest(value=value):
                calls, stderr = self.softphone_codec_calls('--migrate', NETHVOICE_SOFTPHONE_CODECS=value)
                self.assertIn(softphones.format(value), calls)
                self.assertIn(stored.format(value), calls)
                self.assertIn(phones, calls)
                self.assertEqual(stderr, '')

    def test_invalid_softphone_codecs_keep_the_default(self):
        for value in ['h264,vp8', 'g729', 'gsm,h264', 'alaw,vp9', 'ALAW', 'alaw, vp8', 'alaw,,vp8',
                      'alaw,', "alaw'; DROP TABLE sip; --", 'alaw\nvp8']:
            with self.subTest(value=value):
                calls, stderr = self.softphone_codec_calls('--migrate', NETHVOICE_SOFTPHONE_CODECS=value)
                self.assertIn("SET s.data = 'opus,g722,ulaw,alaw,h264,vp8'", calls)
                self.assertIn("VALUES ('softphone_codecs', 'opus,g722,ulaw,alaw,h264,vp8')", calls)
                self.assertIn('Invalid NETHVOICE_SOFTPHONE_CODECS', stderr)
        calls, stderr = self.softphone_codec_calls('--migrate', NETHVOICE_SOFTPHONE_CODECS='')
        self.assertIn("SET s.data = 'opus,g722,ulaw,alaw,h264,vp8'", calls)
        self.assertEqual(stderr, '')

    def test_softphone_codecs_option_changes_only_softphones(self):
        calls, _ = self.softphone_codec_calls('--softphone-codecs', NETHVOICE_SOFTPHONE_CODECS='alaw,h264,vp8')
        self.assertEqual(calls, """--skip-ssl asterisk
REPLACE INTO admin (variable, value) VALUES ('softphone_codecs', 'alaw,h264,vp8');
UPDATE sip s JOIN rest_devices_phones d ON d.extension = s.id
SET s.data = 'alaw,h264,vp8'
WHERE s.keyword = 'allow' AND d.type IN ('webrtc','nethlink','mobile');
""".replace('--skip-ssl', '-u root -h 127.0.0.1 -P 20100 --skip-ssl'))
        calls, _ = self.softphone_codec_calls()
        self.assertNotIn('softphone_codecs', calls)
        self.assertNotIn('UPDATE sip s JOIN rest_devices_phones', calls)

    def test_first_sql_failure_stops_preparation(self):
        result = self.run_init()
        self.assertEqual(result.returncode, 91)
        self.assertEqual((self.root / 'calls').read_text(), 'called')


if __name__ == '__main__':
    unittest.main()
