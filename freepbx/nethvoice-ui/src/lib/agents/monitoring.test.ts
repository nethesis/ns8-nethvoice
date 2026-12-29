//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en/translation.json'
import itMessages from '@/i18n/it/translation.json'
import {
  duration,
  formatPercent,
  phoneNumber,
  providerCodeText,
  runErrorText,
  runPage,
  timeline,
  tracePage,
} from '@/lib/agents/monitoring'
import type { Run, TraceEvent } from '@/lib/agents/types'

const i18n = createI18n({
  legacy: false,
  locale: 'en',
  fallbackLocale: 'en',
  missingWarn: false,
  fallbackWarn: false,
  messages: { en, it: itMessages },
})

const composer = i18n.global
const t = (key: string, named?: Record<string, unknown>) => composer.t(key, named ?? {})
const te = (key: string) => composer.te(key)
const use = (language: 'en' | 'it') => {
  composer.locale.value = language
}
const text = (code: string) => runErrorText(code, t, te)

const start: TraceEvent = {
  event_id: 'start',
  span_id: 'span',
  event_type: 'trace_started',
  phase: 'tool',
  status: 'running',
  elapsed_ms: 100,
  occurred_at: 'synthetic',
}

const end: TraceEvent = {
  ...start,
  event_id: 'end',
  event_type: 'trace_finished',
  status: 'completed',
  elapsed_ms: 500,
  duration_ms: 400,
}

describe('monitoring presentation', () => {
  it('collapses and deduplicates a span while keeping its start', () => {
    const result = timeline([start, end, end])

    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({ elapsed_ms: 100, duration_ms: 400, status: 'completed' })
    expect(start.status).toBe('running')
  })

  it('keeps the completion when the observations arrive in reverse order', () => {
    expect(timeline([end, start])[0]).toMatchObject({
      elapsed_ms: 100,
      duration_ms: 400,
      status: 'completed',
    })
  })

  it('shows unavailable values distinctly from zero', () => {
    expect(duration(null)).toBe('—')
    expect(duration(0)).toBe('0 ms')
    expect(duration(2500)).toBe('2.5 s')
  })

  it('formats numbers for the language of the interface', () => {
    expect(duration(2500, 'it')).toBe('2,5 s')
    expect(duration(1234567, 'it')).toBe('1234,57 s')
    expect(formatPercent(1, 3, 'en')).toBe('33%')
    expect(formatPercent(0, 0, 'it')).toBe('0%')
  })

  it('shows phone numbers as stored and a dash when absent', () => {
    expect(phoneNumber('+39 0000 000000')).toBe('+39 0000 000000')
    expect(phoneNumber(null)).toBe('—')
    expect(phoneNumber('')).toBe('—')
    expect(phoneNumber(undefined)).toBe('—')
  })
})

describe('run error text', () => {
  it('describes catalog codes and keeps the code for support', () => {
    use('en')
    expect(text('destination_denied')).toBe(
      'The destination is not permitted for this agent (destination_denied)',
    )
    use('it')
    expect(text('duration_exceeded')).toBe(
      'È stata raggiunta la durata massima della chiamata (duration_exceeded)',
    )
  })

  it('describes coded families', () => {
    use('en')
    expect(text('provider_http_503')).toBe(
      'The provider replied with HTTP error 503 (provider_http_503)',
    )
    expect(text('provider_hangup_127')).toBe(
      'The provider ended the call with cause 127 (provider_hangup_127)',
    )
    expect(text('setup_provider_accept_failed')).toBe(
      'Setup failed: Provider acceptance (setup_provider_accept_failed)',
    )
    expect(text('consultation_moh_timeout')).toBe(
      'Consultation timed out at step: music on hold (consultation_moh_timeout)',
    )
  })

  it('falls back to the raw code', () => {
    use('en')
    expect(text('unknown_future_code')).toBe('unknown_future_code')
    expect(providerCodeText('insufficient_quota', t, te)).toBe(
      'Provider quota exhausted (insufficient_quota)',
    )
    expect(providerCodeText('other', t, te)).toBe('other')
  })

  it('describes provider warnings in both languages', () => {
    use('en')
    expect(providerCodeText('input_audio_rate_limit_exceeded', t, te)).toBe(
      'The provider dropped some caller audio because it arrived too fast (input_audio_rate_limit_exceeded)',
    )
    use('it')
    expect(providerCodeText('input_audio_rate_limit_exceeded', t, te)).toMatch(
      /^Il provider ha scartato parte dell'audio del chiamante/,
    )
  })
})

const FS_MODULE = 'node:fs'
const SATELLITE = '../../../../../satellite/voice_agent/'
const testUrl = import.meta.url
const { readFileSync } = (await import(/* @vite-ignore */ FS_MODULE)) as {
  readFileSync: (path: URL, encoding: 'utf8') => string
}

const satellite = (file: string) => readFileSync(new URL(SATELLITE + file, testUrl), 'utf8')

const words = (source: string) => [...source.matchAll(/'([a-z_]+)'/g)].map((match) => match[1])

const monitoringSource = satellite('monitoring.py')
const baseEvents = monitoringSource.match(/^EVENTS = frozenset\(\(([\s\S]*?)\)\)\n/m)?.[1] ?? ''
const consultationStates =
  monitoringSource.match(/'consultation_' \+ state for state in \(([^)]*)\)/)?.[1] ?? ''
const events = [
  ...words(baseEvents),
  ...words(consultationStates).map((state) => `consultation_${state}`),
]
const phases = words(
  satellite('telemetry.py').match(/^PHASES = frozenset\(\(([\s\S]*?)\)\)\n/m)?.[1] ?? '',
)

describe('run event labels', () => {
  it('reads the events and phases of the service', () => {
    expect(events).toContain('consultation_announced')
    expect(events).toContain('consultation_held')
    expect(events.length).toBeGreaterThan(30)
    expect(phases).toContain('provider_answer')
  })

  for (const locale of ['en', 'it'] as const) {
    it(`labels every event in ${locale}`, () => {
      expect(
        events.filter(
          (event) =>
            !composer.te(`agents.run_events.${event}`, locale) &&
            !composer.te(`agents.run_detail.events.${event}`, locale),
        ),
      ).toEqual([])
    })

    it(`labels every phase in ${locale}`, () => {
      expect(
        phases.filter((phase) => !composer.te(`agents.monitoring.phases_map.${phase}`, locale)),
      ).toEqual([])
    })
  }
})

describe('paginated answers', () => {
  it('reads the pagination of the runs like My Nethesis', () => {
    const runs = [{ run_id: 'run-1' } as Run]

    expect(
      runPage({
        runs,
        pagination: {
          page: 2,
          page_size: 25,
          total_count: 60,
          total_pages: 3,
          has_next: true,
          has_prev: true,
        },
      }),
    ).toEqual({ items: runs, has_more: true, total: 60, page_size: 25 })
  })

  it('reads the cursor of the next trace page only when there is one', () => {
    const trace = [{ event_id: 'e1', event_type: 'run_started', occurred_at: '' }]

    expect(tracePage({ trace, pagination: { has_next: true, next_cursor: 'abc' } })).toEqual({
      items: trace,
      next_cursor: 'abc',
    })
    expect(tracePage({ trace: [], pagination: { has_next: false, next_cursor: 'abc' } })).toEqual({
      items: [],
      next_cursor: null,
    })
  })
})
