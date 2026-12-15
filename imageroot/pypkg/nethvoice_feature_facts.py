#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

VOICE_AGENT_TABLES = ('voice_agent_agents', 'voice_agent_versions', 'voice_agent_bindings', 'voice_agent_runs')
RUN_OUTCOMES = ('running', 'completed', 'fallback', 'failed', 'interrupted', 'transferred', 'ended_by_agent')
PROVIDERS = ('openai', 'grok')
RUNS_DAYS = 30


def tables_query(names):
    listed = ', '.join(f"'{name}'" for name in names)
    return f"SELECT CONCAT(TABLE_SCHEMA, '.', TABLE_NAME) FROM information_schema.TABLES WHERE TABLE_NAME IN ({listed});"


def pairs(rows, columns=2):
    for row in rows:
        parts = row.split('\t')
        if len(parts) == columns:
            yield parts


def counts(rows, keys, other=None):
    result = dict.fromkeys(keys, 0)
    if other is not None:
        result[other] = 0
    for key, count in pairs(rows):
        if key in result:
            result[key] += int(count)
        elif other is not None:
            result[other] += int(count)
    return result


def voice_agents(enabled, existing, query, ampdb, cdrdb):
    facts = {
        'nethvoice_voice_agents_enabled': enabled,
        'nethvoice_voice_agents_count': 0,
        'nethvoice_voice_agents_by_kind': {'builtin': 0, 'custom': 0},
        'nethvoice_voice_agents_enabled_count': 0,
        'nethvoice_voice_agents_published_count': 0,
        'nethvoice_voice_agents_bindings_by_provider': dict.fromkeys(PROVIDERS, 0),
        'nethvoice_voice_agents_routes_count': int(query(ampdb, "SELECT COUNT(*) FROM incoming WHERE destination LIKE 'voice-agent-%';")[0]),
        'nethvoice_voice_agents_tools_count': 0,
        'nethvoice_voice_agents_runs_last_30d': 0,
        'nethvoice_voice_agents_runs_last_30d_by_outcome': dict.fromkeys(RUN_OUTCOMES, 0),
        'nethvoice_voice_agents_runs_last_30d_by_provider': dict.fromkeys(PROVIDERS + ('other',), 0),
        'nethvoice_voice_agents_minutes_last_30d': 0,
    }
    if f'{ampdb}.voice_agent_agents' in existing:
        for kind, enabled_flag, published, count in pairs(query(ampdb,
                "SELECT kind, enabled, active_workflow_version IS NOT NULL, COUNT(*) FROM voice_agent_agents "
                "WHERE removed = 0 GROUP BY 1, 2, 3;"), 4):
            count = int(count)
            facts['nethvoice_voice_agents_count'] += count
            if kind in facts['nethvoice_voice_agents_by_kind']:
                facts['nethvoice_voice_agents_by_kind'][kind] += count
            if enabled_flag == '1':
                facts['nethvoice_voice_agents_enabled_count'] += count
            if published == '1':
                facts['nethvoice_voice_agents_published_count'] += count
        if f'{ampdb}.voice_agent_versions' in existing:
            facts['nethvoice_voice_agents_tools_count'] = int(query(ampdb,
                "SELECT COUNT(DISTINCT t.tool_id) FROM voice_agent_agents a JOIN voice_agent_versions v "
                "ON v.agent_id = a.agent_id AND v.workflow_version = a.active_workflow_version, "
                "JSON_TABLE(v.definition_json, '$.tool_bindings[*]' COLUMNS (tool_id VARCHAR(64) PATH '$.tool_id', "
                "enabled VARCHAR(8) PATH '$.enabled')) t WHERE a.removed = 0 AND t.enabled = 'true';")[0])
    if f'{ampdb}.voice_agent_bindings' in existing:
        facts['nethvoice_voice_agents_bindings_by_provider'] = counts(query(ampdb,
            "SELECT provider, COUNT(*) FROM voice_agent_bindings WHERE removed = 0 GROUP BY provider;"), PROVIDERS)
    if f'{cdrdb}.voice_agent_runs' in existing:
        milliseconds = 0
        for outcome, provider, count, duration in pairs(query(cdrdb,
                "SELECT outcome, IFNULL(provider, ''), COUNT(*), IFNULL(SUM(duration_ms), 0) FROM voice_agent_runs "
                f"WHERE started_at >= NOW() - INTERVAL {RUNS_DAYS} DAY GROUP BY 1, 2;"), 4):
            count = int(count)
            facts['nethvoice_voice_agents_runs_last_30d'] += count
            if outcome in RUN_OUTCOMES:
                facts['nethvoice_voice_agents_runs_last_30d_by_outcome'][outcome] += count
            facts['nethvoice_voice_agents_runs_last_30d_by_provider'][provider if provider in PROVIDERS else 'other'] += count
            milliseconds += int(duration)
        facts['nethvoice_voice_agents_minutes_last_30d'] = round(milliseconds / 60000, 1)
    return facts

