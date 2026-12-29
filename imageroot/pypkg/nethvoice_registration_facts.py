#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import re
import subprocess

from nvmetrics.trunks import parse_contacts

TIMEOUT = 10
PHYSICAL_PHONES_QUERY = (
    "SELECT DISTINCT extension FROM rest_devices_phones WHERE type = 'physical' "
    "AND user_id IS NOT NULL AND extension IS NOT NULL AND extension != '';"
)
_REGISTRATION_RE = re.compile(r"^ \S.*?/sips?:\S*\s+.*\s(\S+)\s+\(exp\.[^)]*\)\s*$")
_REGISTRATION_STATES = {'Registered': 'registered', 'Rejected': 'rejected'}
UNREACHABLE = 'Unavail'


def asterisk(command, run=None, timeout=TIMEOUT):
    run = run or subprocess.run
    result = run(['podman', 'exec', 'freepbx', 'asterisk', '-rx', command],
                 stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout, check=True)
    return result.stdout


def parse_registrations(text):
    counts = {'registered': 0, 'rejected': 0, 'other': 0}
    for line in text.splitlines():
        match = _REGISTRATION_RE.match(line)
        if match:
            counts[_REGISTRATION_STATES.get(match.group(1), 'other')] += 1
    return counts


def trunks_registration(text):
    return {'nethvoice_trunks_registration': parse_registrations(text)}


def physical_phones(rows, contacts_text):
    extensions = {row.strip() for row in rows if row.strip() != ''}
    contacts = parse_contacts(contacts_text)
    registered = sum(1 for extension in extensions
                     if any(status != UNREACHABLE for status in contacts.get(extension, [])))
    return {
        'nethvoice_physical_phones_count': len(extensions),
        'nethvoice_physical_phones_registered': registered,
    }
