# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
import email
import email.policy
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'freepbx/var/lib/asterisk/bin/send_email'

FAKE_SMTPLIB = '''
import json
import os

class SMTP:
    def __init__(self, *args, **kwargs):
        pass
    def starttls(self, **kwargs):
        pass
    def login(self, *args):
        pass
    def sendmail(self, sender, recipients, data):
        with open(os.environ['TEST_SENT'], 'w') as sent:
            json.dump({'sender': sender, 'recipients': recipients, 'data': data.decode('utf-8')}, sent)
    def quit(self):
        pass

SMTP_SSL = SMTP
'''


class SendEmailSenderTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        stubs = self.root / 'stubs'
        (stubs / 'mysql').mkdir(parents=True)
        (stubs / 'mysql' / '__init__.py').write_text('')
        (stubs / 'mysql' / 'connector.py').write_text('')
        (stubs / 'requests.py').write_text('')
        (stubs / 'smtplib.py').write_text(FAKE_SMTPLIB)
        self.stubs = stubs

    def send(self, **environment):
        sent = self.root / 'sent.json'
        env = {key: value for key, value in os.environ.items()
               if not key.startswith(('SMTP_', 'BRAND_', 'SATELLITE_', 'NETHVOICE_'))}
        env.update({'SMTP_ENABLED': '1', 'SMTP_HOST': 'smtp.example.test', 'SMTP_PORT': '25',
                    'PYTHONPATH': str(self.stubs), 'TEST_SENT': str(sent)}, **environment)
        result = subprocess.run([sys.executable, str(SCRIPT)], input='To: user@example.test\nSubject: Test\n\nBody\n',
                                env=env, capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)
        delivery = json.loads(sent.read_text())
        raw = delivery['data'].split('\n\n', 1)[0]
        message = email.message_from_string(delivery['data'], policy=email.policy.default)
        return delivery['sender'], raw, message['From']

    def assert_sender(self, brand, display_name, address):
        sender, raw, header = self.send(BRAND_NAME=brand)
        self.assertEqual(sender, address)
        self.assertEqual(len(header.addresses), 1)
        self.assertEqual(header.addresses[0].display_name, display_name)
        self.assertEqual(header.addresses[0].addr_spec, address)
        self.assertEqual(header.defects, ())
        self.assertTrue(raw.isascii(), raw)

    def test_stock_brand_keeps_the_sender(self):
        sender, raw, header = self.send(BRAND_NAME='NethVoice')
        self.assertEqual(sender, 'nethvoice@example.test')
        self.assertIn('From: NethVoice <nethvoice@example.test>', raw)

    def test_without_a_brand_the_sender_is_nethvoice(self):
        self.assert_sender('', 'NethVoice', 'nethvoice@example.test')

    def test_brand_names_with_quotes_and_angle_brackets_give_a_valid_sender(self):
        self.assert_sender('Acme "Voice" <Lab>', 'Acme "Voice" <Lab>', 'acme_voice_lab@example.test')
        self.assert_sender("D'Angelo & Co.", "D'Angelo & Co.", 'dangelo__co@example.test')

    def test_accented_brand_names_are_encoded(self):
        self.assert_sender('Società Telefonica', 'Società Telefonica', 'societa_telefonica@example.test')

    def test_a_brand_without_address_characters_falls_back_to_nethvoice(self):
        self.assert_sender('...', '...', 'nethvoice@example.test')

    def test_configured_sender_is_kept(self):
        sender, raw, header = self.send(BRAND_NAME='Acme', SMTP_FROM_ADDRESS='Help Desk <help@example.test>')
        self.assertEqual(sender, 'help@example.test')
        self.assertIn('From: Help Desk <help@example.test>', raw)


if __name__ == '__main__':
    unittest.main()
