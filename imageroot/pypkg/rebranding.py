#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

"""Tell whether the subscription of the cluster allows rebranding."""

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
