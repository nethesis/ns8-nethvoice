//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Run, RunList, TraceEvent, TraceList } from '@/lib/agents/types'

const dateLocale = (locale: string): string => (locale === 'en' ? 'en-GB' : locale)

export type RunPage = { items: Run[]; has_more: boolean; total: number; page_size: number }

export type TracePage = { items: TraceEvent[]; next_cursor: string | null }

export function runPage({ runs, pagination }: RunList): RunPage {
  return {
    items: runs,
    has_more: pagination.has_next,
    total: pagination.total_count,
    page_size: pagination.page_size,
  }
}

export function tracePage({ trace, pagination }: TraceList): TracePage {
  return { items: trace, next_cursor: pagination.has_next ? pagination.next_cursor : null }
}

export function formatNumber(value: number, locale = 'en', maximumFractionDigits = 0): string {
  return new Intl.NumberFormat(dateLocale(locale), { maximumFractionDigits }).format(value)
}

export function formatPercent(part: number, total: number, locale = 'en') {
  return new Intl.NumberFormat(dateLocale(locale), {
    style: 'percent',
    maximumFractionDigits: 0,
  }).format(total ? part / total : 0)
}

export function duration(value: number | null | undefined, locale = 'en'): string {
  if (value == null) {
    return '—'
  }
  return value < 1000
    ? `${formatNumber(Math.round(value), locale)} ms`
    : `${formatNumber(value / 1000, locale, 2)} s`
}

export function phoneNumber(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value : '—'
}

const parseUtc = (value: string): Date =>
  new Date(value.replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? '' : 'Z'))

export function formatDateTime(value: string, locale: string): string {
  const date = parseUtc(value)

  if (Number.isNaN(date.getTime())) {
    return value
  }
  return date.toLocaleString(dateLocale(locale), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

export function formatTime(value: string, locale: string): string {
  const date = parseUtc(value)

  if (Number.isNaN(date.getTime())) {
    return value
  }
  return date.toLocaleTimeString(dateLocale(locale), {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

export function formatDay(value: string, locale: string, month = false): string {
  const date = parseUtc(`${value} 00:00:00`)

  if (Number.isNaN(date.getTime())) {
    return value
  }
  return date.toLocaleDateString(dateLocale(locale), {
    timeZone: 'UTC',
    ...(month ? {} : { day: 'numeric' }),
    month: month ? 'long' : 'short',
    year: 'numeric',
  })
}

export function timeline(events: TraceEvent[]): TraceEvent[] {
  const spans = new Map<string, TraceEvent>()
  const result: TraceEvent[] = []
  const seen = new Set<string>()

  for (const event of events) {
    if (seen.has(event.event_id)) {
      continue
    }
    seen.add(event.event_id)

    if (!event.span_id) {
      result.push({ ...event })
      continue
    }
    const existing = spans.get(event.span_id)

    if (existing) {
      if (event.event_type === 'trace_started' && existing.event_type === 'trace_finished') {
        existing.elapsed_ms = event.elapsed_ms
        existing.parent_span_id ||= event.parent_span_id
      } else {
        const started = existing.elapsed_ms
        Object.assign(existing, event, { elapsed_ms: started })
      }
      continue
    }
    const entry = { ...event }

    if (
      event.event_type === 'trace_finished' &&
      event.elapsed_ms != null &&
      event.duration_ms != null
    ) {
      entry.elapsed_ms = Math.max(0, event.elapsed_ms - event.duration_ms)
    }
    spans.set(event.span_id, entry)
    result.push(entry)
  }
  return result.sort((a, b) => (a.elapsed_ms ?? Infinity) - (b.elapsed_ms ?? Infinity))
}

type Translate = (key: string, named?: Record<string, unknown>) => string

type Exists = (key: string) => boolean

const described = (text: string, code: string) => (text ? `${text} (${code})` : code)

export function runErrorReason(code: string, t: Translate, te: Exists): string | null {
  if (te(`agents.monitoring.run_errors.${code}`)) {
    return t(`agents.monitoring.run_errors.${code}`)
  }
  const http = /^provider_http_([0-9]+)$/.exec(code)

  if (http) {
    return t('agents.monitoring.error_patterns.provider_http', { status: http[1] })
  }
  const hangup = /^provider_hangup_([0-9]+)$/.exec(code)

  if (hangup) {
    return t('agents.monitoring.error_patterns.provider_hangup', { cause: hangup[1] })
  }
  const setup = /^setup_([a-z_]+)_failed$/.exec(code)

  if (setup) {
    const id = setup[1] ?? ''
    const phase =
      id === 'tool_catalog'
        ? t('agents.monitoring.error_patterns.tool_catalog')
        : id === 'run_storage'
          ? t('agents.monitoring.error_patterns.run_storage')
          : te(`agents.monitoring.phases_map.${id}`)
            ? t(`agents.monitoring.phases_map.${id}`)
            : id
    return t('agents.monitoring.error_patterns.setup_failed', { phase })
  }
  const consultation = /^consultation_([a-z]+)_(failed|timeout)$/.exec(code)

  if (consultation && te(`agents.monitoring.consultation_stages.${consultation[1]}`)) {
    return t(
      consultation[2] === 'failed'
        ? 'agents.monitoring.error_patterns.consultation_failed'
        : 'agents.monitoring.error_patterns.consultation_timeout',
      { stage: t(`agents.monitoring.consultation_stages.${consultation[1]}`) },
    )
  }
  return null
}

export function runErrorText(code: string, t: Translate, te: Exists): string {
  const reason = runErrorReason(code, t, te)
  return reason ? described(reason, code) : code
}

export function providerCodeText(code: string, t: Translate, te: Exists): string {
  for (const group of ['agents.run_detail.provider_codes.', 'agents.monitoring.provider_codes.']) {
    if (te(`${group}${code}`)) {
      return described(t(`${group}${code}`), code)
    }
  }
  return code
}
