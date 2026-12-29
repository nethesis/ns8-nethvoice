#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

"""A user domain belongs to one NethVoice instance only. Two instances on the
same domain happen on development machines (and right after a clone or a
restore), but make no sense in production: the domain is refused when it is
chosen, never when an instance keeps the domain it already has."""

import agent

IN_USE_ERROR = 'user_domain_in_use'


def in_use(module_id, rdb=None):
    """Map each user domain used by another NethVoice instance to the sorted
    ids of those instances. The instance module_id is left out."""
    rdb = rdb or agent.redis_connect(use_replica=True)
    domains = {}
    for key in rdb.scan_iter(match='module/*/environment'):
        other = key.split('/')[1]
        if other == module_id:
            continue
        environment = rdb.hgetall(key)
        if agent.get_image_name_from_url(environment.get('IMAGE_URL', '')) != 'nethvoice':
            continue
        domain = environment.get('USER_DOMAIN', '')
        if domain:
            domains.setdefault(domain, []).append(other)
    return {domain: sorted(others) for domain, others in domains.items()}


def conflicts(requested, current, domains_in_use):
    """Return the other instances that forbid choosing the requested domain:
    none when the instance keeps its current domain."""
    if not requested or requested == current:
        return []
    return domains_in_use.get(requested, [])


def validation(domain):
    return [{'field': 'user_domain', 'parameter': 'user_domain', 'value': domain, 'error': IN_USE_ERROR}]
