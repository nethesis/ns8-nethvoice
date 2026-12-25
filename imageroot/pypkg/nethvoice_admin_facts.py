#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import json
import subprocess

ADMINS_DIRECTORY = '/var/lib/nethvoice/admins'
ADMINS_FILE = 'admins.json'
TWO_FACTOR_FILE = 'two-factor.json'
FULL_ACCESS = 'full_access'


def read_file(name, run=None, timeout=10):
    run = run or subprocess.run
    path = f'{ADMINS_DIRECTORY}/{name}'
    result = run(['podman', 'exec', 'freepbx', 'sh', '-c', 'test ! -e "$1" || cat "$1"', 'sh', path],
                 stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout)
    if result.returncode != 0:
        raise RuntimeError(f'cannot read {path}: ' + (result.stderr or '').strip())
    return result.stdout


def parse_admins(text):
    if text.strip() == '':
        return None, {}
    data = json.loads(text)
    if not isinstance(data, dict) or not isinstance(data.get('admins'), dict):
        raise ValueError('unknown format of admins.json')
    entries = {}
    for username, entry in data['admins'].items():
        if isinstance(entry, dict):
            entries[str(username).lower()] = entry
    return data.get('domain'), entries


def enabled_two_factor(text, domain):
    if text.strip() == '':
        return set()
    data = json.loads(text)
    if not isinstance(data, dict) or not isinstance(data.get('users'), dict):
        raise ValueError('unknown format of two-factor.json')
    if domain is not None and data.get('domain') != domain:
        return set()
    return {str(user).lower() for user, entry in data['users'].items()
            if isinstance(entry, dict) and entry.get('enabled') is True}


def access_level(entry):
    if entry.get('read_only') is True:
        return 'read_only'
    if entry.get('permissions') == [FULL_ACCESS]:
        return 'administrator'
    return 'limited'


def summarize(admins_text, two_factor_text, administrator):
    administrator = (administrator or '').strip().lower()
    domain, entries = parse_admins(admins_text)
    entries.pop(administrator, None)
    enabled = enabled_two_factor(two_factor_text, domain)

    by_access = {'administrator': 0, 'limited': 0, 'read_only': 0}
    by_section = {}
    required = 1 if administrator else 0
    for entry in entries.values():
        by_access[access_level(entry)] += 1
        permissions = entry.get('permissions') or []
        if permissions != [FULL_ACCESS]:
            for section in permissions:
                by_section[section] = by_section.get(section, 0) + 1
        if entry.get('two_factor_required') is True:
            required += 1

    users = set(entries)
    if administrator:
        users.add(administrator)
    return {
        'nethvoice_admin_ui_enabled': administrator != '',
        'nethvoice_admins_count': len(entries),
        'nethvoice_admins_by_access': by_access,
        'nethvoice_admins_by_section': dict(sorted(by_section.items())),
        'nethvoice_admins_two_factor_required_count': required,
        'nethvoice_admins_two_factor_enabled_count': len(users & enabled),
    }
