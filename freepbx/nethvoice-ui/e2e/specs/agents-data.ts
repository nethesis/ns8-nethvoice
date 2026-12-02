//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { readFileSync } from 'node:fs'
import type { MockApi, MockRequest, MockResponse } from '../fixtures/mockApi'

const CONTRACTS = new URL(
  '../../../var/www/html/freepbx/rest/lib/agents/contracts/',
  import.meta.url,
)

const readContract = (file: string) => JSON.parse(readFileSync(new URL(file, CONTRACTS), 'utf8'))

const capabilities = readContract('provider-models-v2.json')

export const TOOLS: { id: string; version: number; defaults: unknown }[] =
  readContract('tools-v5.json')

export const AGENTS_PATH = '/freepbx/rest/agents'

export const AGENTS_CSRF = 'e2e-agents-csrf'

export const MODEL_CATALOG = {
  items: capabilities.openai.models,
  backend_models: capabilities.openai.backend_models,
  default_model: capabilities.openai.default,
  source: 'provider_api',
  selection: 'selectable',
}

type Json = Record<string, unknown>

export type ToolBindingMock = {
  tool_id: string
  tool_version: number
  enabled: boolean
  config: unknown
}

export type DraftMock = Json & {
  contract_version: number
  provider_binding_id: string | null
  conversation: Json & { instructions: string; model: string | null }
  tool_bindings: ToolBindingMock[]
  max_call_duration_seconds: number
  execution?: string
  role?: string
}

export type ProfileMock = Json & {
  agent_id: string
  name: string
  revision: number
  workflow_version: number | null
  draft: DraftMock
}

type ProfileBody = { profile: { name: string; draft: DraftMock }; expected_revision: number }

type RevisionBody = { expected_revision: number }

export function emptyDraft(): DraftMock {
  return {
    contract_version: 8,
    provider_binding_id: null,
    conversation: {
      language: 'en',
      voice: '',
      greeting: '',
      instructions: '',
      model: null,
      options: null,
    },
    tool_bindings: TOOLS.map((tool) => ({
      tool_id: tool.id,
      tool_version: tool.version,
      enabled: tool.id !== 'telephony.hangup',
      config: structuredClone(tool.defaults),
    })),
    fallback_destination_id: 'hangup',
    max_call_duration_seconds: 600,
    debug: { transcription_enabled: false, retention_hours: 24 },
  }
}

export function consultationDraft(): DraftMock {
  const draft = emptyDraft()

  draft.conversation.instructions = 'You are the internal call consultation assistant.'
  draft.max_call_duration_seconds = 60
  draft.contract_version = 9
  draft.role = 'consultation'
  draft.chat_model = null
  draft.consultation = { mode: 'direct', phone: false, chat: false, assistant_id: null }

  for (const binding of draft.tool_bindings) {
    binding.enabled = false
  }
  return draft
}

export function profile(values: Json = {}): ProfileMock {
  return {
    agent_id: 'receptionist',
    agent_type: 'basic_voice',
    name: 'Receptionist',
    kind: 'builtin',
    destination_id: 'agent:receptionist',
    enabled: false,
    revision: 1,
    workflow_version: null,
    draft_version: 1,
    sync_status: 'synced',
    routable: false,
    published: null,
    draft: emptyDraft(),
    ...values,
  }
}

export const OPENAI_TRUNK: Json = {
  binding_id: 'trunk_openai',
  name: 'OpenAI production',
  provider: 'openai',
  revision: 1,
  sync_status: 'synced',
  openai_project_id: 'proj_test',
  api_key_configured: true,
  api_key_source: 'stored',
  webhook_secret_configured: false,
  webhook_status: 'not_configured',
}

export type AgentsMock = {
  sipLab: boolean
  trunks: Json[]
  profiles: Record<string, ProfileMock>
  assistants: Json[]
  runs: Json[]
  csrfHeaders: string[]
}

type Override = (request: MockRequest, mock: AgentsMock) => MockResponse | undefined

export function mockAgents(
  mockApi: MockApi,
  options: Partial<AgentsMock> = {},
  overrides: Record<string, Override> = {},
): AgentsMock {
  const mock: AgentsMock = {
    sipLab: false,
    trunks: [structuredClone(OPENAI_TRUNK)],
    profiles: { receptionist: profile() },
    assistants: [],
    runs: [],
    csrfHeaders: [],
    ...options,
  }
  let created = 0

  const on = (method: string, path: string, handler: (request: MockRequest) => MockResponse) => {
    mockApi.on(method, `${AGENTS_PATH}${path}`, (request) => {
      if (method !== 'GET') {
        mock.csrfHeaders.push(request.headers['x-agents-csrf'] ?? '')
      }
      return overrides[`${method} ${path}`]?.(request, mock) ?? handler(request)
    })
  }

  on('GET', '/access', () => ({ json: { contract_version: 8, csrf: AGENTS_CSRF } }))
  on('GET', '/catalog', () => ({
    json: {
      sip_lab_enabled: mock.sipLab,
      agent_types: [
        { id: 'basic_voice', name: 'Basic Voice' },
        { id: 'consultation', name: 'Internal consultation assistant' },
        { id: 'cleverai', name: 'CleverAI' },
      ],
      tools: TOOLS,
      draft_defaults: emptyDraft(),
      consultation_defaults: consultationDraft(),
      consultation_assistants: mock.assistants,
      extensions: [],
      providers: mock.sipLab ? ['openai', 'grok', 'cleverai'] : ['openai'],
      default_language: 'it',
      languages: [
        { id: 'it', label: 'Italiano (it)' },
        { id: 'en', label: 'English (en)' },
      ],
      provider_credentials: { openai: { environment_available: true } },
    },
  }))
  on('GET', '/trunks', () => ({ json: { items: mock.trunks } }))
  on('POST', '/trunks/models', () => ({ json: MODEL_CATALOG }))
  on('GET', '/trunks/:id/voices', () => ({ json: { items: [{ id: 'ara', label: 'Ara' }] } }))
  on('GET', '/destinations', (request) => {
    const items =
      request.query.get('type') === 'queue'
        ? [
            { id: 'queue:401', name: 'Sales', type: 'queue', available: true },
            { id: 'queue:402', name: 'Support', type: 'queue', available: true },
          ]
        : [
            { id: 'extension:201', name: 'Alice', type: 'extension', available: true },
            { id: 'extension:202', name: 'Bob', type: 'extension', available: true },
          ]
    return {
      json: { items, next_offset: null, total: items.length, modules: {}, unavailable_ids: [] },
    }
  })
  on('GET', '/profiles', () => ({ json: { items: Object.values(mock.profiles) } }))
  on('POST', '/profiles', (request) => {
    const body = request.body as ProfileBody
    created += 1
    const id = created > 1 ? `agent_new${created}` : 'agent_new'
    const external = body.profile.draft.execution === 'cleverai'
    const consultation = body.profile.draft.role === 'consultation'

    mock.profiles[id] = profile({
      agent_id: id,
      kind: 'custom',
      name: body.profile.name,
      destination_id: `agent:${id}`,
      agent_type: external ? 'cleverai' : consultation ? 'consultation' : 'basic_voice',
      enabled: external,
      routable: external,
      draft_version: external ? null : 1,
      draft: body.profile.draft,
    })
    return { json: mock.profiles[id] }
  })
  on('GET', '/profiles/:id', (request) => {
    const record = mock.profiles[request.path.split('/').pop() ?? '']
    return record ? { json: record } : { status: 404, json: { error: 'agent_not_found' } }
  })
  on('PUT', '/profiles/:id', (request) => {
    const id = request.path.split('/').pop() ?? ''
    const record = mock.profiles[id]
    const body = request.body as ProfileBody

    if (!record) {
      return { status: 404, json: { error: 'agent_not_found' } }
    }

    if (body.expected_revision !== record.revision) {
      return { status: 409, json: { error: 'revision_conflict' } }
    }
    mock.profiles[id] = {
      ...record,
      name: body.profile.name,
      draft: body.profile.draft,
      revision: record.revision + 1,
      draft_version: (record.workflow_version || 0) + 1,
    }
    return { json: mock.profiles[id] }
  })
  on('POST', '/profiles/:id/publish', (request) => {
    const id = request.path.split('/').at(-2) ?? ''
    const record = mock.profiles[id]
    const body = request.body as RevisionBody

    if (!record) {
      return { status: 404, json: { error: 'agent_not_found' } }
    }

    if (body.expected_revision !== record.revision) {
      return { status: 409, json: { error: 'revision_conflict' } }
    }
    const version = (record.workflow_version || 0) + 1

    mock.profiles[id] = {
      ...record,
      revision: record.revision + 1,
      workflow_version: version,
      draft_version: version,
      enabled: true,
      routable: true,
      published: { ...record.draft, workflow_version: version },
    }
    return { json: mock.profiles[id] }
  })
  on('DELETE', '/profiles/:id', (request) => {
    const id = request.path.split('/').pop() ?? ''
    delete mock.profiles[id]
    return { json: { deleted: true } }
  })
  on('POST', '/synchronize', () => ({ json: { synchronized: true } }))
  on('GET', '/runs', () => ({ json: { items: mock.runs, next_page: null } }))
  on('POST', '/runs/search', () => ({ json: { items: mock.runs, next_page: null } }))
  on('GET', '/monitoring/summary', () => ({
    json: {
      resolution: 'day',
      from: '2026-11-25',
      to: '2026-12-01',
      coverage: { total_runs: 0, instrumented_runs: 0, partial_runs: 0, incomplete_runs: 0 },
      outcomes: [],
      trends: [],
      latencies: {},
      phases: [],
      tools: [],
      errors: [],
    },
  }))
  on('GET', '/monitoring/health', () => ({
    json: { stale: false, observed_at: '2026-12-01T10:00:00Z', active_calls: 0 },
  }))
  return mock
}
