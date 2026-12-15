#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "imageroot" / "pypkg"))

import nethvoice_feature_facts as feature  # noqa: E402

ALL_VOICE_AGENT_TABLES = {"asterisk.voice_agent_agents", "asterisk.voice_agent_versions",
                          "asterisk.voice_agent_bindings", "asteriskcdrdb.voice_agent_runs"}


class FakeDatabase:
    def __init__(self, answers):
        self.answers = answers
        self.queries = []

    def __call__(self, db, query):
        self.queries.append((db, query))
        for fragment, rows in self.answers.items():
            if fragment in query:
                return rows
        raise AssertionError("unexpected query: " + query)


VOICE_AGENT_ANSWERS = {
    "FROM incoming": ["2"],
    "FROM voice_agent_agents WHERE removed": ["builtin\t1\t1\t1", "custom\t0\t0\t2", "custom\t1\t1\t3"],
    "JSON_TABLE": ["3"],
    "FROM voice_agent_bindings": ["openai\t2", "grok\t1"],
    "FROM voice_agent_runs": ["completed\topenai\t4\t240000", "failed\t\t1\t0", "transferred\tgrok\t2\t60000",
                              "mystery\tother\t1\t0"],
}


class VoiceAgentsTest(unittest.TestCase):
    def test_counts_agents_bindings_routes_tools_and_runs(self):
        result = feature.voice_agents(True, ALL_VOICE_AGENT_TABLES, FakeDatabase(VOICE_AGENT_ANSWERS), "asterisk", "asteriskcdrdb")
        self.assertEqual(result, {
            "nethvoice_voice_agents_enabled": True,
            "nethvoice_voice_agents_count": 6,
            "nethvoice_voice_agents_by_kind": {"builtin": 1, "custom": 5},
            "nethvoice_voice_agents_enabled_count": 4,
            "nethvoice_voice_agents_published_count": 4,
            "nethvoice_voice_agents_bindings_by_provider": {"openai": 2, "grok": 1},
            "nethvoice_voice_agents_routes_count": 2,
            "nethvoice_voice_agents_tools_count": 3,
            "nethvoice_voice_agents_runs_last_30d": 8,
            "nethvoice_voice_agents_runs_last_30d_by_outcome": {
                "running": 0, "completed": 4, "fallback": 0, "failed": 1, "interrupted": 0, "transferred": 2,
                "ended_by_agent": 0},
            "nethvoice_voice_agents_runs_last_30d_by_provider": {"openai": 4, "grok": 2, "other": 2},
            "nethvoice_voice_agents_minutes_last_30d": 5.0,
        })

    def test_tables_that_were_never_created_give_zeros(self):
        database = FakeDatabase({"FROM incoming": ["0"]})
        result = feature.voice_agents(False, set(), database, "asterisk", "asteriskcdrdb")
        self.assertFalse(result["nethvoice_voice_agents_enabled"])
        self.assertEqual(result["nethvoice_voice_agents_count"], 0)
        self.assertEqual(result["nethvoice_voice_agents_runs_last_30d"], 0)
        self.assertEqual(result["nethvoice_voice_agents_bindings_by_provider"], {"openai": 0, "grok": 0})
        self.assertEqual(len(database.queries), 1)

    def test_reads_the_runs_of_the_last_30_days_through_the_start_index(self):
        database = FakeDatabase(VOICE_AGENT_ANSWERS)
        feature.voice_agents(True, ALL_VOICE_AGENT_TABLES, database, "asterisk", "asteriskcdrdb")
        runs = [query for db, query in database.queries if "voice_agent_runs" in query]
        self.assertEqual(len(runs), 1)
        self.assertIn("WHERE started_at >= NOW() - INTERVAL 30 DAY", runs[0])
        self.assertEqual([db for db, query in database.queries if "voice_agent_runs" in query], ["asteriskcdrdb"])

    def test_never_reads_names_prompts_or_secrets(self):
        database = FakeDatabase(VOICE_AGENT_ANSWERS)
        output = json.dumps(feature.voice_agents(True, ALL_VOICE_AGENT_TABLES, database, "asterisk", "asteriskcdrdb"))
        for db, query in database.queries:
            select = query.split("FROM")[0]
            for column in ("name", "secrets", "settings_json", "agent_id", "destination_id"):
                self.assertNotIn(column, select)
        self.assertNotIn("voice-agent-", output)

    def test_tables_query(self):
        self.assertEqual(feature.tables_query(("a", "b")),
                         "SELECT CONCAT(TABLE_SCHEMA, '.', TABLE_NAME) FROM information_schema.TABLES WHERE TABLE_NAME IN ('a', 'b');")


if __name__ == "__main__":
    unittest.main()
