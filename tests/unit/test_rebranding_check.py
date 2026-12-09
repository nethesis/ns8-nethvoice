#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import io
import json
import tempfile
import types
import unittest
from contextlib import redirect_stderr
from pathlib import Path

from event_test_utils import load_script

PYPKG = Path(__file__).resolve().parents[2] / 'imageroot' / 'pypkg'

NEW_MY = {
    'provider': 'nsent',
    'system_id': 'NETH-0000-1111-2222',
    'auth_token': 'my_public.secret-token',
    'collect_url': 'https://collect.example.org/collect/api/systems',
}
LEGACY_MY = {'provider': 'nsent', 'system_id': '00000000-aaaa-bbbb-cccc-000000000000', 'auth_token': 'abc123'}
COMMUNITY = {
    'provider': 'nscom',
    'system_id': '11111111-aaaa-bbbb-cccc-000000000000',
    'auth_token': 'community-token',
    'dartagnan_url': 'https://community.example.org/api',
}


class RequestException(OSError):
    pass


class HTTPError(RequestException):
    pass


class FakeResponse:
    def __init__(self, status_code=200, body=None, text=None):
        self.status_code = status_code
        self.body = body
        self.text = text

    def json(self):
        if self.text is not None:
            return json.loads(self.text)
        return self.body

    def raise_for_status(self):
        if self.status_code >= 400:
            raise HTTPError(f'{self.status_code} for url https://example.org/{NEW_MY["system_id"]}')


def collect_answer(enabled):
    return FakeResponse(body={'code': 200, 'message': 'rebranding retrieved successfully',
                              'data': {'enabled': enabled, 'system': [], 'applications': []}})


class CheckTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.cache = Path(directory.name) / 'rebranding-status.json'
        self.calls = []
        self.result = None
        requests = types.ModuleType('requests')
        requests.RequestException = RequestException
        requests.get = self.get
        self.rebranding = load_script('rebranding', PYPKG / 'rebranding.py', {'requests': requests})

    def get(self, url, **kwargs):
        self.calls.append((url, kwargs))
        if isinstance(self.result, Exception):
            raise self.result
        return self.result

    def check(self, subscription, result, now='2026-11-20T09:00:00Z', cache_path=None):
        self.result = result
        err = io.StringIO()
        with redirect_stderr(err):
            status = self.rebranding.check(subscription, cache_path=cache_path or str(self.cache),
                                           now=lambda: now)
        return status, err.getvalue()

    def test_good_answer_is_returned_with_its_time(self):
        status, _ = self.check(NEW_MY, collect_answer(True))
        self.assertEqual(status, {'active': True, 'cached': False, 'check_failed': False,
                                  'checked_at': '2026-11-20T09:00:00Z'})

    def test_community_and_unsubscribed_systems_are_inactive_without_calls(self):
        for subscription in (COMMUNITY, {}, {'provider': 'nsent'}, dict(NEW_MY, provider='')):
            with self.subTest(subscription=subscription):
                status, _ = self.check(subscription, collect_answer(True))
                self.assertEqual(status, {'active': False, 'cached': False, 'check_failed': False,
                                          'checked_at': ''})
        self.assertEqual(self.calls, [])

    def test_failures_without_cache_are_reported_as_inactive(self):
        failures = {
            'network': RequestException('https://collect.example.org NETH-0000-1111-2222 unreachable'),
            'non-200': FakeResponse(status_code=503, body={'data': {'enabled': True}}),
            'bad JSON': FakeResponse(text='<html>maintenance</html>'),
            'not an object': FakeResponse(body=['enabled']),
        }
        for name, failure in failures.items():
            with self.subTest(failure=name):
                status, err = self.check(NEW_MY, failure)
                self.assertEqual(status, {'active': False, 'cached': False, 'check_failed': True,
                                          'checked_at': ''})
                self.assertIn('rebranding: subscription check failed', err)
                self.assertNotIn('secret-token', err)
                self.assertNotIn('NETH-0000-1111-2222', err)

    def test_last_good_answer_is_used_when_my_is_unreachable(self):
        self.check(NEW_MY, collect_answer(True), now='2026-11-19T08:00:00Z')

        status, _ = self.check(NEW_MY, RequestException('timeout'))

        self.assertEqual(status, {'active': True, 'cached': True, 'check_failed': True,
                                  'checked_at': '2026-11-19T08:00:00Z'})

    def test_system_refused_by_new_my_is_inactive_and_replaces_the_cache(self):
        self.check(NEW_MY, collect_answer(True), now='2026-11-19T08:00:00Z')

        status, _ = self.check(NEW_MY, FakeResponse(status_code=401, body={'code': 401}))

        self.assertEqual(status, {'active': False, 'cached': False, 'check_failed': False,
                                  'checked_at': '2026-11-20T09:00:00Z'})
        status, _ = self.check(NEW_MY, RequestException('timeout'))
        self.assertEqual((status['active'], status['cached']), (False, True))

    def test_legacy_unauthorized_answer_is_still_a_failed_check(self):
        status, _ = self.check(LEGACY_MY, FakeResponse(status_code=401))
        self.assertTrue(status['check_failed'])

    def test_cache_keeps_a_disabled_answer_too(self):
        self.check(NEW_MY, collect_answer(False))
        status, _ = self.check(NEW_MY, FakeResponse(status_code=500))
        self.assertEqual((status['active'], status['cached']), (False, True))

    def test_cache_is_refreshed_by_every_good_answer(self):
        self.check(NEW_MY, collect_answer(True), now='2026-11-19T08:00:00Z')
        self.check(NEW_MY, collect_answer(False), now='2026-11-20T08:00:00Z')

        status, _ = self.check(NEW_MY, RequestException('timeout'))

        self.assertEqual((status['active'], status['checked_at']), (False, '2026-11-20T08:00:00Z'))

    def test_cache_of_another_subscription_is_ignored(self):
        self.check(NEW_MY, collect_answer(True))
        status, _ = self.check(dict(NEW_MY, system_id='NETH-9999-8888-7777'), RequestException('timeout'))
        self.assertEqual((status['active'], status['cached']), (False, False))

    def test_cache_file_holds_no_credentials(self):
        self.check(NEW_MY, collect_answer(True))
        content = self.cache.read_text()
        self.assertEqual(sorted(json.loads(content)), ['active', 'checked_at', 'subscription'])
        for secret in ('NETH-0000-1111-2222', 'secret-token'):
            self.assertNotIn(secret, content)

    def test_damaged_cache_is_ignored(self):
        for content in ('not json', '[]', '{"subscription": "x"}'):
            with self.subTest(content=content):
                self.cache.write_text(content)
                status, _ = self.check(NEW_MY, RequestException('timeout'))
                self.assertEqual((status['active'], status['cached']), (False, False))

    def test_cache_write_failure_does_not_fail_the_check(self):
        status, err = self.check(NEW_MY, collect_answer(True),
                                 cache_path=str(self.cache.parent / 'missing' / 'cache.json'))
        self.assertTrue(status['active'])
        self.assertIn('cannot save the status cache', err)


if __name__ == '__main__':
    unittest.main()
