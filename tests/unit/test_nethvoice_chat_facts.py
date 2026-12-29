#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "imageroot" / "pypkg"))

import nethvoice_chat_facts as chat  # noqa: E402

NOW = time.time()
RECENT = int((NOW - 2 * 86400) * 1000000)
OLD = int((NOW - 40 * 86400) * 1000000)
HOST = "chat.internal"
ROOM_HOST = "conference.chat.internal"
CONSULTATION = "consultation-" + "a1" * 16
TEXT = "the quarterly figures are ready"

ARCHIVE_SCHEMA = (
    "CREATE TABLE archive (username text NOT NULL, timestamp BIGINT UNSIGNED NOT NULL, peer text NOT NULL, "
    "bare_peer text NOT NULL, xml text NOT NULL, txt text, id INTEGER PRIMARY KEY AUTOINCREMENT, kind text, "
    "nick text, origin_id text, created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP)",
    "CREATE INDEX i_archive_timestamp ON archive (timestamp)",
    "CREATE TABLE muc_room (name text NOT NULL, host text NOT NULL, opts text NOT NULL, "
    "created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP)",
)
GATEWAY_SCHEMA = (
    "CREATE TABLE web_subs (node TEXT PRIMARY KEY, username TEXT NOT NULL, endpoint TEXT NOT NULL, "
    "p256dh TEXT NOT NULL, auth TEXT NOT NULL, created INTEGER NOT NULL)",
    "CREATE TABLE pnm_tokens (node TEXT PRIMARY KEY, username TEXT NOT NULL, selector TEXT NOT NULL, "
    "token TEXT NOT NULL, app_id TEXT NOT NULL, created INTEGER NOT NULL)",
    "CREATE TABLE users (username TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', "
    "missing_since INTEGER NOT NULL DEFAULT 0, inactive INTEGER NOT NULL DEFAULT 0)",
)


def jid(user, resource=None):
    return f"{user}@{HOST}" + (f"/{resource}" if resource else "")


def room(name):
    return f"{name}@{ROOM_HOST}"


def personal(owner, peer, stamp, origin=None):
    bare = peer.split("/")[0]
    return (owner, stamp, peer, bare, f"<message><body>{TEXT}</body></message>", TEXT, "chat", "", origin)


def group(name, sender, stamp):
    return (room(name), stamp, jid(sender, "n"), jid(sender), f"<message><body>{TEXT}</body></message>", TEXT,
            "groupchat", sender, f"{name}-{sender}-{stamp}")


ARCHIVE_ROWS = [
    personal("alice", jid("bob"), RECENT, "o-1"),
    personal("bob", jid("alice", "web"), RECENT + 1, "o-1"),
    personal("alice", jid("bob", "app"), RECENT + 2, "o-2"),
    personal("carol", jid("alice"), RECENT + 3),
    personal("alice", jid("carol", "desk"), RECENT + 4),
    personal("alice", jid("bob"), OLD, "o-old"),
    personal("bob", jid("alice", "web"), OLD + 1, "o-old"),
    personal("erin", jid("frank", "web"), OLD + 2),
    personal("alice", room("cti-sales"), RECENT + 5, "o-room"),
    group("cti-sales", "dave", RECENT + 6),
    group("cti-sales", "dave", RECENT + 7),
    group("manual-x1", "g~guest1", RECENT + 8),
    group("manual-x1", "erin", OLD + 3),
    group(CONSULTATION, "voice-agent-assistant", RECENT + 9),
    group(CONSULTATION, "alice", RECENT + 10),
    (room("cti-sales"), RECENT + 11, room("cti-sales"), room("cti-sales"), "<message/>", "", "groupchat", "", None),
]
ROOM_ROWS = [("cti-sales", ROOM_HOST, "[]"), ("manual-x1", ROOM_HOST, "[]"), (CONSULTATION, ROOM_HOST, "[]")]
USER_ROWS = [("alice", "Alice", 0, 0), ("bob", "Bob", 0, 1), ("carol", "Carol", 1700000000, 0), ("dave", "Dave", 0, 0),
             ("voice-agent-assistant", "Assistant", 0, 0), ("g~guest1", "Guest", 0, 0)]
WEB_SUB_ROWS = [("n1", "alice", "https://push.example.com/1", "k", "a", 1), ("n2", "alice", "https://push.example.com/2", "k", "a", 1)]
PNM_ROWS = [("n3", "alice", "sel", "secret-device-token", "app", 1), ("n4", "dave", "sel", "other-device-token", "app", 1)]

EXPECTED_ARCHIVE = {"direct": 3, "group": 3, "senders": 4, "rooms": 2}
EXPECTED_GATEWAY = {"users": 2, "push_users": 2}


def build(path, schema, inserts):
    connection = sqlite3.connect(path)
    connection.execute("PRAGMA journal_mode=WAL")
    for statement in schema:
        connection.execute(statement)
    for statement, rows in inserts:
        connection.executemany(statement, rows)
    connection.commit()
    connection.close()


class ChatDatabasesTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.archive = os.path.join(self.directory.name, "chat.db")
        self.gateway = os.path.join(self.directory.name, "chat-gw.db")
        build(self.archive, ARCHIVE_SCHEMA, [
            ("INSERT INTO archive (username, timestamp, peer, bare_peer, xml, txt, kind, nick, origin_id) "
             "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", ARCHIVE_ROWS),
            ("INSERT INTO muc_room (name, host, opts) VALUES (?, ?, ?)", ROOM_ROWS),
        ])
        build(self.gateway, GATEWAY_SCHEMA, [
            ("INSERT INTO users VALUES (?, ?, ?, ?)", USER_ROWS),
            ("INSERT INTO web_subs VALUES (?, ?, ?, ?, ?, ?)", WEB_SUB_ROWS),
            ("INSERT INTO pnm_tokens VALUES (?, ?, ?, ?, ?, ?)", PNM_ROWS),
        ])

    def run_reader(self, kind, path):
        return subprocess.run([sys.executable, "-I", chat.__file__, kind, str(chat.since(NOW)), path],
                              capture_output=True, text=True, check=True, timeout=30)

    def test_counts_direct_and_group_messages_senders_rooms_and_push_users(self):
        archive = self.run_reader("archive", self.archive)
        gateway = self.run_reader("gateway", self.gateway)
        self.assertEqual(json.loads(archive.stdout), EXPECTED_ARCHIVE)
        self.assertEqual(json.loads(gateway.stdout), EXPECTED_GATEWAY)
        self.assertEqual(archive.stderr + gateway.stderr, "")

    def test_reports_only_counts(self):
        output = self.run_reader("archive", self.archive).stdout + self.run_reader("gateway", self.gateway).stdout
        for private in ("alice", "bob", "carol", "dave", "guest", "o-1", "cti-sales", "manual-x1", "consultation",
                        "quarterly", "push.example.com", "device-token", HOST):
            self.assertNotIn(private, output)
        self.assertTrue(re.fullmatch(r'[{}":,\sa-z_0-9]*', output), output)

    def test_queries_never_read_message_bodies(self):
        for query in list(chat.ARCHIVE_QUERIES.values()) + list(chat.GATEWAY_QUERIES.values()):
            self.assertTrue(query.startswith("SELECT COUNT("), query)
            self.assertIsNone(re.search(r"\b(xml|txt|nick|endpoint|token|p256dh|auth)\b", query), query)

    def test_a_missing_database_gives_null(self):
        missing = os.path.join(self.directory.name, "none.db")
        self.assertIsNone(json.loads(self.run_reader("archive", missing).stdout))
        self.assertFalse(os.path.exists(missing))

    def test_an_unreadable_database_gives_null_and_logs_the_error(self):
        broken = os.path.join(self.directory.name, "broken.db")
        Path(broken).write_text("not a database")
        result = self.run_reader("archive", broken)
        self.assertIsNone(json.loads(result.stdout))
        self.assertIn("chat facts [archive]", result.stderr)

    def test_a_database_of_the_current_user_is_read_in_place(self):
        self.assertEqual(chat.become_owner(self.gateway), self.gateway)

    def test_databases_are_opened_read_only(self):
        with self.assertRaises(sqlite3.OperationalError):
            chat.count(self.gateway, {"write": "INSERT INTO users (username) VALUES ('x') RETURNING 1"}, 0)
        connection = sqlite3.connect(self.gateway)
        self.assertEqual(connection.execute("SELECT COUNT(*) FROM users").fetchone()[0], len(USER_ROWS))
        connection.close()

    def test_a_slow_query_is_interrupted(self):
        slow = {"slow": "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) SELECT COUNT(*) FROM n"}
        started = time.monotonic()
        with self.assertRaises(sqlite3.OperationalError):
            chat.count(self.gateway, slow, 0, seconds=0.2)
        self.assertLess(time.monotonic() - started, 5)


class ReadDatabasesTest(unittest.TestCase):
    def test_reads_each_volume_through_podman_unshare(self):
        calls = []
        answers = {"archive": json.dumps(EXPECTED_ARCHIVE), "gateway": json.dumps(EXPECTED_GATEWAY)}

        def run(command, **kwargs):
            calls.append((command, kwargs))
            if command[:3] == ["podman", "volume", "inspect"]:
                return subprocess.CompletedProcess(command, 0, stdout=f"/volumes/{command[3]}/_data\n", stderr="")
            return subprocess.CompletedProcess(command, 0, stdout=answers[command[5]], stderr="")

        self.assertEqual(chat.read_databases(123, run=run), {"archive": EXPECTED_ARCHIVE, "gateway": EXPECTED_GATEWAY})
        readers = [(command, kwargs) for command, kwargs in calls if command[1] == "unshare"]
        self.assertEqual([command[5:] for command, kwargs in readers], [
            ["archive", "123", "/volumes/chat-data/_data/chat.db"],
            ["gateway", "123", "/volumes/chat-gw/_data/chat-gw.db"],
        ])
        for command, kwargs in readers:
            self.assertEqual(command[:5], ["podman", "unshare", "python3", "-I", os.path.abspath(chat.__file__)])
            self.assertEqual(kwargs["timeout"], chat.TIMEOUT)
            self.assertTrue(kwargs["check"])

    def test_a_missing_volume_gives_null_without_reading(self):
        def run(command, **kwargs):
            if command[:3] == ["podman", "volume", "inspect"]:
                return subprocess.CompletedProcess(command, 125, stdout="", stderr="no such volume")
            raise AssertionError("unexpected command: " + " ".join(command))

        self.assertEqual(chat.read_databases(1, run=run), {"archive": None, "gateway": None})

    def test_the_window_is_30_days_in_microseconds(self):
        self.assertEqual(chat.since(1000000000), (1000000000 - 30 * 86400) * 1000000)


class SummarizeTest(unittest.TestCase):
    def test_enabled(self):
        self.assertEqual(chat.summarize(True, {"archive": EXPECTED_ARCHIVE, "gateway": EXPECTED_GATEWAY}), {
            "nethvoice_chat_users_count": 2,
            "nethvoice_chat_active_users_last_30d": 4,
            "nethvoice_chat_messages_last_30d": {"direct": 3, "group": 3},
            "nethvoice_chat_group_rooms_count": 2,
            "nethvoice_chat_push_users_count": 2,
        })

    def test_disabled_gives_zeros_without_reading(self):
        self.assertEqual(chat.summarize(False, {"archive": EXPECTED_ARCHIVE}), {
            "nethvoice_chat_users_count": 0,
            "nethvoice_chat_active_users_last_30d": 0,
            "nethvoice_chat_messages_last_30d": {"direct": 0, "group": 0},
            "nethvoice_chat_group_rooms_count": 0,
            "nethvoice_chat_push_users_count": 0,
        })

    def test_unreadable_databases_give_null(self):
        self.assertEqual(set(chat.summarize(True, {}).values()), {None})
        partial = chat.summarize(True, {"archive": None, "gateway": EXPECTED_GATEWAY})
        self.assertIsNone(partial["nethvoice_chat_messages_last_30d"])
        self.assertEqual(partial["nethvoice_chat_push_users_count"], 2)


if __name__ == "__main__":
    unittest.main()
