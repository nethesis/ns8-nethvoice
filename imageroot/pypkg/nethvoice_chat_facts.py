#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import json
import os
import sqlite3
import subprocess
import sys
import time
import urllib.parse

TIMEOUT = 30
QUERY_SECONDS = 10
BUSY_SECONDS = 5
DAYS = 30
ARCHIVE = ('chat-data', 'chat.db')
GATEWAY = ('chat-gw', 'chat-gw.db')
ASSISTANT = 'voice-agent-assistant'
ROOMS = "'%@conference.%'"
PEOPLE = (f"bare_peer NOT LIKE {ROOMS} AND bare_peer NOT LIKE 'g~%' "
          f"AND bare_peer NOT LIKE '{ASSISTANT}@%'")

ARCHIVE_QUERIES = {
    'direct': (
        "SELECT COUNT(DISTINCT CASE WHEN origin <> '' THEN "
        "min(username, peer_user) || char(10) || max(username, peer_user) || char(10) || origin END) "
        "+ COALESCE(SUM(origin = '' AND instr(peer, '/') > 0), 0) "
        "FROM (SELECT username, peer, COALESCE(origin_id, '') AS origin, "
        "substr(bare_peer, 1, instr(bare_peer, '@') - 1) AS peer_user FROM archive "
        f"WHERE kind = 'chat' AND timestamp >= :since AND bare_peer NOT LIKE {ROOMS})"
    ),
    'group': (
        "SELECT COUNT(*) FROM archive WHERE kind = 'groupchat' AND timestamp >= :since "
        f"AND username NOT LIKE 'consultation-%' AND bare_peer NOT LIKE {ROOMS}"
    ),
    'senders': (
        "SELECT COUNT(DISTINCT bare_peer) FROM archive WHERE timestamp >= :since "
        "AND ((kind = 'chat' AND instr(peer, '/') > 0) "
        "OR (kind = 'groupchat' AND username NOT LIKE 'consultation-%')) "
        f"AND {PEOPLE}"
    ),
    'rooms': "SELECT COUNT(*) FROM muc_room WHERE name NOT LIKE 'consultation-%'",
}
GATEWAY_QUERIES = {
    'users': (
        "SELECT COUNT(*) FROM users WHERE inactive = 0 AND missing_since = 0 "
        f"AND username <> '{ASSISTANT}' AND username NOT LIKE 'g~%'"
    ),
    'push_users': "SELECT COUNT(*) FROM (SELECT username FROM web_subs UNION SELECT username FROM pnm_tokens)",
}
DATABASES = {'archive': (ARCHIVE, ARCHIVE_QUERIES), 'gateway': (GATEWAY, GATEWAY_QUERIES)}


def since(now, days=DAYS):
    return int((now - days * 86400) * 1000000)


def count(path, queries, since_us, seconds=QUERY_SECONDS):
    connection = sqlite3.connect('file:' + urllib.parse.quote(path) + '?mode=ro', uri=True, timeout=BUSY_SECONDS)
    try:
        connection.execute('PRAGMA temp_store = MEMORY')
        deadline = time.monotonic() + seconds
        connection.set_progress_handler(lambda: time.monotonic() > deadline, 10000)
        result = {}
        for name, query in queries.items():
            params = {'since': since_us} if ':since' in query else {}
            result[name] = int(connection.execute(query, params).fetchone()[0] or 0)
        return result
    finally:
        connection.close()


def become_owner(path):
    owner = os.stat(path)
    if os.geteuid() == owner.st_uid:
        return path
    os.chroot(os.path.dirname(os.path.abspath(path)))
    os.chdir('/')
    os.setgid(owner.st_gid)
    os.setuid(owner.st_uid)
    return '/' + os.path.basename(path)


def main(argv):
    kind, since_us, path = argv[0], int(argv[1]), argv[2]
    result = None
    if os.path.isfile(path):
        try:
            result = count(become_owner(path), DATABASES[kind][1], since_us)
        except Exception as ex:
            print(f'chat facts [{kind}]: {type(ex).__name__}: {ex}', file=sys.stderr)
    json.dump(result, sys.stdout)


def volume_file(volume, name, run=None, timeout=TIMEOUT):
    run = run or subprocess.run
    result = run(['podman', 'volume', 'inspect', volume, '--format', '{{.Mountpoint}}'], stdin=subprocess.DEVNULL,
                 capture_output=True, text=True, timeout=timeout)
    mountpoint = result.stdout.strip() if result.returncode == 0 else ''
    return f'{mountpoint}/{name}' if mountpoint else ''


def read_databases(since_us, run=None, timeout=TIMEOUT):
    run = run or subprocess.run
    databases = {}
    for kind, ((volume, name), _) in DATABASES.items():
        path = volume_file(volume, name, run=run, timeout=timeout)
        if not path:
            databases[kind] = None
            continue
        result = run(['podman', 'unshare', 'python3', '-I', os.path.abspath(__file__), kind, str(since_us), path],
                     stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout, check=True)
        if result.stderr:
            print(result.stderr.strip(), file=sys.stderr)
        databases[kind] = json.loads(result.stdout)
    return databases


def summarize(enabled, databases):
    if enabled:
        archive = databases.get('archive')
        gateway = databases.get('gateway')
    else:
        archive = dict.fromkeys(ARCHIVE_QUERIES, 0)
        gateway = dict.fromkeys(GATEWAY_QUERIES, 0)
    return {
        'nethvoice_chat_users_count': gateway['users'] if gateway else None,
        'nethvoice_chat_active_users_last_30d': archive['senders'] if archive else None,
        'nethvoice_chat_messages_last_30d': {'direct': archive['direct'], 'group': archive['group']} if archive else None,
        'nethvoice_chat_group_rooms_count': archive['rooms'] if archive else None,
        'nethvoice_chat_push_users_count': gateway['push_users'] if gateway else None,
    }


if __name__ == '__main__':
    main(sys.argv[1:])
