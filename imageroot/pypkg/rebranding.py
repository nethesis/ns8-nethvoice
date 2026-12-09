#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

"""Tell whether the subscription of the cluster allows rebranding."""

import datetime
import hashlib
import json
import os
import sys

import requests

LEGACY_URL = 'https://my.nethesis.it/api/systems/rebranding'
TIMEOUT = 20


def is_active(subscription):
    """Ask my.nethesis.it if rebranding is enabled for this system.

    `subscription` is the cluster/subscription hash. Network and server
    errors are raised: the caller must not take them as "not enabled".
    """
    if not subscription or subscription.get('provider') != 'nsent':
        return False

    system_id = subscription.get('system_id')
    if not system_id:
        return False

    collect_url = subscription.get('collect_url')
    if not collect_url:
        # Subscription not moved to the new my.nethesis.it yet
        response = requests.get(f'{LEGACY_URL}/{system_id}', timeout=TIMEOUT)
        response.raise_for_status()
        return 'brand' in response.json()

    response = requests.get(
        f'{collect_url}/rebranding',
        auth=(system_id, subscription.get('auth_token', '')),
        timeout=TIMEOUT,
    )
    if response.status_code == 401:
        # Credentials no longer valid, e.g. the system was removed
        return False
    response.raise_for_status()
    data = response.json().get('data') or {}
    return data.get('enabled') is True


CACHE_FILE = 'rebranding-status.json'


def _subscription_key(subscription):
    return hashlib.sha256(subscription['system_id'].encode()).hexdigest()


def _now():
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def _read_cache(path, key):
    try:
        with open(path) as cache:
            content = json.load(cache)
    except (OSError, ValueError):
        return None
    if not isinstance(content, dict) or content.get('subscription') != key:
        return None
    if not isinstance(content.get('active'), bool) or not isinstance(content.get('checked_at'), str):
        return None
    return content


def _write_cache(path, key, active, checked_at):
    temporary = f'{path}.tmp'
    try:
        with open(temporary, 'w') as cache:
            json.dump({'subscription': key, 'active': active, 'checked_at': checked_at}, cache)
        os.replace(temporary, path)
    except OSError as error:
        print(f'rebranding: cannot save the status cache: {error.strerror}', file=sys.stderr)


def check(subscription, cache_path=CACHE_FILE, now=_now):
    """Like is_active, but a failed check falls back to the last good answer."""
    result = {'active': False, 'cached': False, 'check_failed': False, 'checked_at': ''}
    if not subscription or subscription.get('provider') != 'nsent' or not subscription.get('system_id'):
        return result
    key = _subscription_key(subscription)
    try:
        active = is_active(subscription)
    except Exception as error:
        print(f'rebranding: subscription check failed: {type(error).__name__}', file=sys.stderr)
        result['check_failed'] = True
        cached = _read_cache(cache_path, key)
        if cached:
            result.update(active=cached['active'], cached=True, checked_at=cached['checked_at'])
        return result
    checked_at = now()
    _write_cache(cache_path, key, active, checked_at)
    result.update(active=active, checked_at=checked_at)
    return result
