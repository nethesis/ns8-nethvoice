#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import base64
import json
import subprocess

SESSIONS_FILE = '/var/lib/whale/secrets/sessions.json'
AUDIENCES = {'phone-island': 'phone_island', 'chat-island': 'chat_island', 'mobile-app': 'mobile_app', 'nethlink': 'nethlink'}
DAYS = 30


def read_sessions(run=None, timeout=10):
    run = run or subprocess.run
    result = run(['podman', 'exec', 'nethcti-middleware', 'sh', '-c', 'test ! -e "$1" || cat "$1"', 'sh', SESSIONS_FILE],
                 stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout)
    if result.returncode != 0:
        raise RuntimeError(f'cannot read {SESSIONS_FILE}: ' + (result.stderr or '').strip())
    return result.stdout


def audience(token):
    try:
        payload = token.split('.')[1]
        claims = json.loads(base64.urlsafe_b64decode(payload + '=' * (-len(payload) % 4)))
    except (AttributeError, IndexError, ValueError, TypeError):
        return None
    value = claims.get('aud') if isinstance(claims, dict) else None
    return value if isinstance(value, str) else None


def summarize(text, now, days=DAYS):
    holders = dict.fromkeys(AUDIENCES.values(), 0)
    active = dict.fromkeys(AUDIENCES.values(), 0)
    sessions = json.loads(text) if text.strip() else []
    if not isinstance(sessions, list):
        raise ValueError('unknown format of sessions.json')
    cutoff = now - days * 86400
    for session in sessions:
        if not isinstance(session, dict):
            continue
        tokens = session.get('jwt_tokens')
        held = {audience(token) for token in tokens} if isinstance(tokens, list) else set()
        used = session.get('integration_last_used')
        used = used if isinstance(used, dict) else {}
        for name, key in AUDIENCES.items():
            if name in held:
                holders[key] += 1
            last = used.get(name)
            if isinstance(last, int) and not isinstance(last, bool) and last >= cutoff:
                active[key] += 1
    return {
        'nethvoice_integration_tokens_by_type': holders,
        'nethvoice_integration_active_last_30d': active,
    }
