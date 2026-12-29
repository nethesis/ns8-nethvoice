#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import base64
import json
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "imageroot" / "pypkg"))

import nethvoice_integration_facts as integration  # noqa: E402

NOW = 1800000000
DAY = 86400


def segment(data):
    return base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")


def token(username, audience=None):
    claims = {"id": username, "iat": NOW - DAY}
    if audience:
        claims["aud"] = audience
    return segment({"alg": "HS256", "typ": "JWT"}) + "." + segment(claims) + ".c2lnbmF0dXJl"


SESSIONS = [
    {
        "username": "mario.rossi",
        "jwt_tokens": [token("mario.rossi"), token("mario.rossi", "phone-island"), token("mario.rossi", "nethlink")],
        "nethcti_token": "mario.rossi:legacy-secret",
        "integration_last_used": {"phone-island": NOW - DAY, "nethlink": NOW - 40 * DAY},
    },
    {
        "username": "luigi.verdi",
        "jwt_tokens": [token("luigi.verdi", "mobile-app"), token("luigi.verdi", "mobile-app"),
                       token("luigi.verdi", "chat-island"), "not-a-jwt", "a.!!!.b", 42],
        "nethcti_token": "luigi.verdi:legacy-secret",
        "integration_last_used": {"mobile-app": NOW - 29 * DAY, "chat-island": True, "admin": NOW},
    },
    {"username": "anna.bianchi", "jwt_tokens": [token("anna.bianchi")], "nethcti_token": "anna.bianchi:legacy-secret"},
    {"username": "former", "jwt_tokens": None, "integration_last_used": {"phone-island": NOW - 2 * DAY}},
    "garbage",
]


class SummarizeTest(unittest.TestCase):
    def test_counts_users_holding_and_using_each_token_type(self):
        self.assertEqual(integration.summarize(json.dumps(SESSIONS), NOW), {
            "nethvoice_integration_tokens_by_type": {"phone_island": 1, "chat_island": 1, "mobile_app": 1, "nethlink": 1},
            "nethvoice_integration_active_last_30d": {"phone_island": 2, "chat_island": 0, "mobile_app": 1, "nethlink": 0},
        })

    def test_sessions_saved_before_usage_was_recorded(self):
        old = [{"username": "mario", "jwt_tokens": [token("mario", "nethlink")], "nethcti_token": "mario:x"}]
        result = integration.summarize(json.dumps(old), NOW)
        self.assertEqual(result["nethvoice_integration_tokens_by_type"]["nethlink"], 1)
        self.assertEqual(set(result["nethvoice_integration_active_last_30d"].values()), {0})

    def test_no_sessions_file_gives_zeros(self):
        result = integration.summarize("", NOW)
        self.assertEqual(result["nethvoice_integration_tokens_by_type"],
                         {"phone_island": 0, "chat_island": 0, "mobile_app": 0, "nethlink": 0})
        self.assertEqual(result["nethvoice_integration_active_last_30d"],
                         {"phone_island": 0, "chat_island": 0, "mobile_app": 0, "nethlink": 0})

    def test_unknown_format_is_an_error(self):
        with self.assertRaises(ValueError):
            integration.summarize('{"sessions": []}', NOW)

    def test_output_has_no_usernames_or_tokens(self):
        output = json.dumps(integration.summarize(json.dumps(SESSIONS), NOW))
        for private in ("mario", "luigi", "anna", "former", "legacy-secret", "eyJ", "c2lnbmF0dXJl", "phone-island"):
            self.assertNotIn(private, output)

    def test_audience_reads_only_the_aud_claim(self):
        self.assertEqual(integration.audience(token("mario", "chat-island")), "chat-island")
        self.assertIsNone(integration.audience(token("mario")))
        self.assertIsNone(integration.audience("not-a-jwt"))
        self.assertIsNone(integration.audience(None))
        self.assertIsNone(integration.audience("x." + segment(["aud"]) + ".y"))
        self.assertIsNone(integration.audience("x." + segment({"aud": ["nethlink"]}) + ".y"))


class ReadSessionsTest(unittest.TestCase):
    def test_reads_the_file_inside_the_middleware_container(self):
        calls = []

        def run(command, **kwargs):
            calls.append((command, kwargs))
            return subprocess.CompletedProcess(command, 0, stdout="[]", stderr="")

        self.assertEqual(integration.read_sessions(run=run), "[]")
        command, kwargs = calls[0]
        self.assertEqual(command[:3], ["podman", "exec", "nethcti-middleware"])
        self.assertEqual(command[-1], "/var/lib/whale/secrets/sessions.json")
        self.assertEqual(kwargs["timeout"], 10)

    def test_a_stopped_middleware_is_an_error(self):
        def run(command, **kwargs):
            return subprocess.CompletedProcess(command, 125, stdout="", stderr="no such container")

        with self.assertRaisesRegex(RuntimeError, "no such container"):
            integration.read_sessions(run=run)


if __name__ == "__main__":
    unittest.main()
