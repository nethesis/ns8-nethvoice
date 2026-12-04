//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { CallsPoint, QueueCalls } from '@/lib/dashboard/calls'

export const MAX_QUEUE_SERIES = 6

export const OTHER_QUEUES_ID = 'other'

export const QUEUE_COLORS = Array.from(
  { length: MAX_QUEUE_SERIES },
  (_, index) => `var(--queue-chart-${index + 1})`,
)

export const OTHER_QUEUES_COLOR = 'var(--queue-chart-other)'

export type QueueSeries = {
  id: string
  name: string | null
  queueCount: number
  color: string
}

export type QueueRow = CallsPoint & { values: (number | null)[] }

export type QueueChart = { series: QueueSeries[]; rows: QueueRow[] }

export type QueueSummary = QueueSeries & {
  total: number
  peak: { time: number; calls: number } | null
}

const byCalls = (first: QueueCalls, second: QueueCalls) =>
  second.total - first.total || first.id.localeCompare(second.id, undefined, { numeric: true })

const sumDefined = (values: (number | null)[]): number | null =>
  values.reduce<number | null>((sum, value) => (value === null ? sum : (sum ?? 0) + value), null)

export const groupQueues = (queues: QueueCalls[], max = MAX_QUEUE_SERIES): QueueChart => {
  const sorted = [...queues].sort(byCalls)
  const shown = sorted.length > max ? sorted.slice(0, max - 1) : sorted
  const others = sorted.slice(shown.length)
  const groups =
    others.length > 0 ? [...shown.map((queue) => [queue]), others] : shown.map((queue) => [queue])
  const series: QueueSeries[] = groups.map((group, index) =>
    group === others
      ? { id: OTHER_QUEUES_ID, name: null, queueCount: others.length, color: OTHER_QUEUES_COLOR }
      : { id: group[0].id, name: group[0].name, queueCount: 1, color: QUEUE_COLORS[index] },
  )
  const callsAt = groups.map((group) =>
    group.map((queue) => new Map(queue.series.map((point) => [point.time, point.calls]))),
  )
  const times = [
    ...new Set(sorted.flatMap((queue) => queue.series.map((point) => point.time))),
  ].sort((first, second) => first - second)
  const rows = times.map((time) => {
    const values = callsAt.map((group) => sumDefined(group.map((calls) => calls.get(time) ?? null)))

    return { time, calls: sumDefined(values), values }
  })

  return { series, rows }
}

export const summarizeQueues = (chart: QueueChart, rows: QueueRow[]): QueueSummary[] =>
  chart.series.map((series, index) =>
    rows.reduce<QueueSummary>(
      (summary, row) => {
        const calls = row.values[index] ?? null

        if (calls === null) {
          return summary
        }
        return {
          ...summary,
          total: summary.total + calls,
          peak: calls > (summary.peak?.calls ?? 0) ? { time: row.time, calls } : summary.peak,
        }
      },
      { ...series, total: 0, peak: null },
    ),
  )

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character)
