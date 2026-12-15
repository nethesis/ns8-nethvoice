#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import subprocess

TIMEOUT = 10
VOICE_AGENT_TABLES = ('voice_agent_agents', 'voice_agent_versions', 'voice_agent_bindings', 'voice_agent_runs')
RUN_OUTCOMES = ('running', 'completed', 'fallback', 'failed', 'interrupted', 'transferred', 'ended_by_agent')
PROVIDERS = ('openai', 'grok')
RUNS_DAYS = 30
PHONEBOOK_SOURCE_TYPES = ('mysql', 'mssql', 'csv', 'infinity')
PHONEBOOK_SYNC_STATUSES = ('ok', 'partial', 'failed', 'running')
DB_CONNECTION_TYPES = ('mysql', 'postgres', 'mssql:7_4', 'mssql:7_3_A', 'mssql:7_3_B', 'mssql:7_2', 'mssql:7_1')
CARD_TEMPLATES_DIRECTORY = '/var/lib/nethserver/nethcti/templates/customer_card'
STOCK_CARD_TEMPLATES = ('table.ejs', 'statistics.ejs')
PHONEBOOK_SOURCES_DIRECTORY = '/etc/phonebook/sources.d'
VIDEO_GATEWAY_PORTS = ('MEDIAMTX_WHEP_PORT', 'MEDIAMTX_API_PORT', 'MEDIAMTX_RTSP_PORT', 'MEDIAMTX_ICE_UDP_PORT',
                       'MEDIAMTX_ICE_TCP_PORT')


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

def freepbx_output(script, run=None, timeout=TIMEOUT):
    run = run or subprocess.run
    result = run(['podman', 'exec', 'freepbx', 'sh', '-c', script], stdin=subprocess.DEVNULL,
                 capture_output=True, text=True, timeout=timeout, check=True)
    return result.stdout


PHONEBOOK_SOURCE_TYPES_SCRIPT = (
    "php -r 'foreach (glob(\"" + PHONEBOOK_SOURCES_DIRECTORY + "/*.json\") ?: [] as $f) { "
    "foreach ((array) json_decode((string) file_get_contents($f), true) as $s) { "
    "echo is_array($s) && is_string($s[\"dbtype\"] ?? null) ? $s[\"dbtype\"] : \"\", \"\\n\"; } }'"
)
CUSTOM_CARD_TEMPLATES_SCRIPT = (
    f"find {CARD_TEMPLATES_DIRECTORY} -maxdepth 1 -type f -name '*.ejs' "
    + ' '.join(f"! -name '{name}'" for name in STOCK_CARD_TEMPLATES) + " 2>/dev/null | wc -l"
)


def phonebook_sources(text):
    result = dict.fromkeys(PHONEBOOK_SOURCE_TYPES + ('other',), 0)
    for line in text.splitlines():
        result[line if line in PHONEBOOK_SOURCE_TYPES else 'other'] += 1
    return {'nethvoice_phonebook_sources_by_type': result}


def video_gateway(env, active):
    return {'nethvoice_video_gateway_enabled': active and all(str(env.get(name, '')).isdigit() for name in VIDEO_GATEWAY_PORTS)}


def service_active(name, run=None, timeout=TIMEOUT):
    run = run or subprocess.run
    result = run(['systemctl', '--user', 'is-active', '--quiet', name], stdin=subprocess.DEVNULL,
                 capture_output=True, text=True, timeout=timeout)
    return result.returncode == 0


def phonebook_sync(existing, query, phonebookdb):
    statuses = dict.fromkeys(PHONEBOOK_SYNC_STATUSES, 0)
    if f'{phonebookdb}.sync_status' in existing:
        statuses = counts(query(phonebookdb, "SELECT status, COUNT(*) FROM sync_status GROUP BY status;"), PHONEBOOK_SYNC_STATUSES)
    return {'nethvoice_phonebook_sync_by_status': statuses}


def db_connections(query):
    return {'nethvoice_db_connections_by_type': counts(query('nethcti3',
        "SELECT type, COUNT(*) FROM user_dbconn GROUP BY type;"), DB_CONNECTION_TYPES, 'other')}


def card_templates(text):
    return {'nethvoice_customer_card_templates_custom_count': int(text.strip() or 0)}


def door_phones(query, ampdb):
    return {'nethvoice_door_phones_count': int(query(ampdb,
        "SELECT COUNT(*) FROM rest_cti_streaming WHERE door_phone IS NOT NULL AND door_phone != '';")[0])}
