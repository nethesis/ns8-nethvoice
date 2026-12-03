//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { v2 } from '../fixtures/mockApi'
import type { MockApi, MockRequest, MockResponse } from '../fixtures/mockApi'
import { AGENTS_PATH, mockAgents, profile } from './agents-data'

type Json = Record<string, unknown>

export const RUN_ID = '77777777-7777-4777-a777-777777777777'

export const CALLER = '+39 333 0000001'

export const CALLED = '0000000100'

const histogram = { samples: 12, mean_ms: 850, p50_ms: 1000, p95_ms: 2500, approximate: true }

export const FALLBACK_RUN: Json = {
  run_id: RUN_ID,
  agent_id: 'receptionist',
  agent_name: 'Receptionist',
  workflow_version: 11,
  started_at: '2026-10-20 12:00:00',
  ended_at: '2026-10-20 12:00:20',
  outcome: 'fallback',
  caller_number: CALLER,
  called_number: CALLED,
  error_code: 'provider_http_503',
  provider: 'openai',
  adapter: 'realtime',
  model: 'synthetic-model',
  monitoring_version: 2,
  trace_status: 'partial',
  incomplete: false,
  duration_ms: 20000,
  usage: { response_input_tokens: 12 },
  usage_complete: false,
  transcripts: [],
}

export const COMPLETED_RUN: Json = {
  ...FALLBACK_RUN,
  run_id: '88888888-8888-4888-a888-888888888888',
  outcome: 'completed',
  error_code: null,
  caller_number: null,
  called_number: null,
  duration_ms: 1500,
}

export const SUMMARY: Json = {
  resolution: 'day',
  from: '2026-10-14',
  to: '2026-10-20',
  coverage: { total_runs: 180, instrumented_runs: 180, partial_runs: 2, incomplete_runs: 1 },
  outcomes: [
    { outcome: 'completed', count: 36 },
    { outcome: 'transferred', count: 90 },
    { outcome: 'fallback', count: 40 },
    { outcome: 'failed', count: 14 },
  ],
  trends: [
    { day: '2026-10-20', outcome: 'transferred', count: 120 },
    { day: '2026-10-20', outcome: 'failed', count: 3 },
  ],
  latencies: { run_duration: histogram, setup_duration: histogram, first_output: histogram },
  phases: [{ id: 'provider_sideband', status: 'failed', ...histogram }],
  tools: [{ id: 'pbx.transfer', status: 'completed', ...histogram }],
  errors: [{ phase: 'provider_sideband', error_code: 'provider_http_503', count: 2 }],
}

export const HEALTH: Json = {
  stale: false,
  degraded: true,
  ari_connected: true,
  spool_writable: true,
  queue_depth: 2,
  oldest_pending_seconds: 5,
  dropped: 1,
  retries: 3,
  last_write_at: '2026-10-20 12:00:00',
}

export const DETAIL_RUN: Json = {
  ...FALLBACK_RUN,
  outcome: 'fallback',
  error_code: 'provider_unavailable',
  adapter: 'live_ws',
  model: 'gpt-live-1',
  published_by: 'admin',
  setup_duration_ms: 1500,
  first_output_ms: 2700,
  usage: { backend_input_tokens: 39148, live_seconds: 86 },
  usage_complete: true,
  call_record_url: '/freepbx/admin/config.php?display=cdr&action=cdr_record&uid=1.2#CDR',
  transcripts: [
    {
      role: 'assistant',
      text: 'Good morning',
      occurred_at: '2026-10-20 12:00:02',
      interrupted: false,
      truncated: false,
    },
    {
      role: 'caller',
      text: 'I would like to talk to sales',
      occurred_at: '2026-10-20 12:00:05',
      interrupted: false,
      truncated: false,
    },
  ],
}

export const TRACE: Json[] = [
  {
    event_id: 'a',
    event_type: 'trace_started',
    span_id: 'parent',
    parent_span_id: null,
    phase: 'tool',
    status: 'running',
    elapsed_ms: 100,
    duration_ms: null,
    occurred_at: '2026-10-20 12:00:00',
  },
  {
    event_id: 'b',
    event_type: 'trace_finished',
    span_id: 'child',
    parent_span_id: 'parent',
    phase: 'provider_sideband',
    status: 'failed',
    elapsed_ms: 500,
    duration_ms: 400,
    http_status: 503,
    error_code: 'provider_http_503',
    occurred_at: '2026-10-20 12:00:01',
  },
  {
    event_id: 'c',
    event_type: 'provider_warning',
    provider_code: 'input_audio_rate_limit_exceeded',
    elapsed_ms: 1500,
    occurred_at: '2026-10-20 12:00:02',
  },
  {
    event_id: 'd',
    event_type: 'consultation_announced',
    elapsed_ms: 3000,
    occurred_at: '2026-10-20 12:00:03',
  },
  {
    event_id: 'e',
    event_type: 'consultation_held',
    elapsed_ms: 3100,
    occurred_at: '2026-10-20 12:00:03',
  },
  {
    event_id: 'f',
    event_type: 'provider_warning',
    provider_code: 'media_output_degraded',
    elapsed_ms: 5000,
    occurred_at: '2026-10-20 12:00:05',
  },
  {
    event_id: 'g',
    event_type: 'consultation_unavailable',
    error_code: 'consultation_recipient_profile',
    destination_id: 'extension:203',
    tool_id: 'pbx.transfer',
    elapsed_ms: 6000,
    occurred_at: '2026-10-20 12:00:06',
  },
]

export type ActivitySeen = {
  summary: URLSearchParams[]
  runs: URLSearchParams[]
  searches: Json[]
  searchCsrf: string[]
}

export type ActivityOptions = {
  runs?: Json[]
  summary?: Json | ((request: MockRequest) => MockResponse)
  health?: Json
  runsPage?: (request: MockRequest) => MockResponse
  search?: (body: Json) => MockResponse
}

export function mockActivity(mockApi: MockApi, options: ActivityOptions = {}): ActivitySeen {
  const seen: ActivitySeen = { summary: [], runs: [], searches: [], searchCsrf: [] }
  const runs = options.runs ?? [FALLBACK_RUN, COMPLETED_RUN]

  mockAgents(
    mockApi,
    {
      profiles: {
        receptionist: profile(),
        sales: profile({ agent_id: 'sales', name: 'Sales', kind: 'custom' }),
      },
    },
    {
      'GET /monitoring/summary': (request) => {
        seen.summary.push(request.query)
        return typeof options.summary === 'function'
          ? options.summary(request)
          : v2({ summary: options.summary ?? SUMMARY })
      },
      'GET /monitoring/health': () => v2({ health: options.health ?? HEALTH }),
      'GET /runs': (request) => {
        seen.runs.push(request.query)
        return options.runsPage?.(request) ?? v2({ runs: { items: runs, has_more: false } })
      },
      'POST /runs/search': (request) => {
        const body = request.body as Json
        seen.searches.push(body)
        seen.searchCsrf.push(request.headers['x-agents-csrf'] ?? '')
        return (
          options.search?.(body) ??
          v2({
            runs: {
              items: String(body.query).includes('333') ? [FALLBACK_RUN] : [],
              has_more: false,
            },
          })
        )
      },
    },
  )
  return seen
}

export function mockRun(mockApi: MockApi, run: () => Json, trace: Json[] = TRACE) {
  mockApi
    .on('GET', `${AGENTS_PATH}/runs/:id`, () => v2({ run: run() }))
    .on('GET', `${AGENTS_PATH}/runs/:id/trace`, () =>
      v2({ trace: { items: trace, next_cursor: null } }),
    )
}
