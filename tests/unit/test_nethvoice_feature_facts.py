#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import json
import subprocess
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


GATEWAY_ENV = {name: "20000" for name in feature.VIDEO_GATEWAY_PORTS}
INTEGRATION_ANSWERS = {
    "FROM sync_status": ["ok\t3", "partial\t1", "failed\t2", "weird\t1"],
    "FROM user_dbconn": ["mysql\t2", "mssql:7_4\t1", "oracle\t1"],
    "FROM rest_cti_streaming": ["2"],
}


def integrations(existing, templates, sources, env, active):
    database = FakeDatabase(INTEGRATION_ANSWERS)
    result = feature.phonebook_sources(sources)
    result.update(feature.phonebook_sync(existing, database, "phonebook"))
    result.update(feature.db_connections(database))
    result.update(feature.card_templates(templates))
    result.update(feature.door_phones(database, "asterisk"))
    result.update(feature.video_gateway(env, active))
    return result


class IntegrationsTest(unittest.TestCase):
    def test_counts_sources_syncs_connections_templates_door_phones_and_gateway(self):
        result = integrations({"phonebook.sync_status"}, " 3\n", "mysql\ncsv\ncsv\ninfinity\nldap\n\n", GATEWAY_ENV, True)
        self.assertEqual(result, {
            "nethvoice_phonebook_sources_by_type": {"mysql": 1, "mssql": 0, "csv": 2, "infinity": 1, "other": 2},
            "nethvoice_phonebook_sync_by_status": {"ok": 3, "partial": 1, "failed": 2, "running": 0},
            "nethvoice_db_connections_by_type": {"mysql": 2, "postgres": 0, "mssql:7_4": 1, "mssql:7_3_A": 0,
                                                 "mssql:7_3_B": 0, "mssql:7_2": 0, "mssql:7_1": 0, "other": 1},
            "nethvoice_customer_card_templates_custom_count": 3,
            "nethvoice_door_phones_count": 2,
            "nethvoice_video_gateway_enabled": True,
        })

    def test_a_phonebook_that_never_synchronized(self):
        result = integrations(set(), "0\n", "", {}, False)
        self.assertEqual(result["nethvoice_phonebook_sync_by_status"], {"ok": 0, "partial": 0, "failed": 0, "running": 0})
        self.assertEqual(result["nethvoice_phonebook_sources_by_type"], {"mysql": 0, "mssql": 0, "csv": 0, "infinity": 0, "other": 0})
        self.assertFalse(result["nethvoice_video_gateway_enabled"])

    def test_the_gateway_needs_its_ports_and_the_running_service(self):
        self.assertFalse(feature.video_gateway(GATEWAY_ENV, False)["nethvoice_video_gateway_enabled"])
        self.assertFalse(feature.video_gateway(dict(GATEWAY_ENV, MEDIAMTX_RTSP_PORT=""), True)["nethvoice_video_gateway_enabled"])
        self.assertTrue(feature.video_gateway(GATEWAY_ENV, True)["nethvoice_video_gateway_enabled"])

    def test_container_scripts_print_only_types_and_a_count(self):
        self.assertIn('$s["dbtype"]', feature.PHONEBOOK_SOURCE_TYPES_SCRIPT)
        self.assertNotIn("password", feature.PHONEBOOK_SOURCE_TYPES_SCRIPT)
        self.assertTrue(feature.CUSTOM_CARD_TEMPLATES_SCRIPT.endswith("| wc -l"))
        self.assertIn("! -name 'table.ejs' ! -name 'statistics.ejs'", feature.CUSTOM_CARD_TEMPLATES_SCRIPT)

    def test_never_reports_hosts_names_or_users(self):
        output = json.dumps(integrations({"phonebook.sync_status"}, "1", "db.example.org\n", GATEWAY_ENV, True))
        self.assertNotIn("example.org", output)
        self.assertNotIn("oracle", output)
        self.assertNotIn("weird", output)

    def test_commands_run_with_a_timeout(self):
        calls = []

        def run(args, **kwargs):
            calls.append((args, kwargs))
            return subprocess.CompletedProcess(args, 3, stdout="2\n", stderr="")

        self.assertEqual(feature.freepbx_output("true", run=run), "2\n")
        self.assertFalse(feature.service_active("mediamtx.service", run=run))
        self.assertEqual(calls[0][0], ["podman", "exec", "freepbx", "sh", "-c", "true"])
        self.assertEqual(calls[1][0], ["systemctl", "--user", "is-active", "--quiet", "mediamtx.service"])
        self.assertTrue(all(kwargs["timeout"] == feature.TIMEOUT for args, kwargs in calls))


if __name__ == "__main__":
    unittest.main()
