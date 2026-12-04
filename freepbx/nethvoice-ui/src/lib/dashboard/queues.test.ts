//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import type { QueueCalls } from '@/lib/dashboard/calls'
import {
  escapeHtml,
  groupQueues,
  MAX_QUEUE_SERIES,
  OTHER_QUEUES_COLOR,
  OTHER_QUEUES_ID,
  QUEUE_COLORS,
  summarizeQueues,
} from './queues'

const HOUR = 3_600_000

const queue = (id: string, calls: (number | null)[], name: string | null = `Queue ${id}`) => ({
  id,
  name,
  total: calls.reduce<number>((sum, value) => sum + (value ?? 0), 0),
  series: calls.map((value, index) => ({ time: index * HOUR, calls: value })),
})

describe('groupQueues', () => {
  it('should stack the queues by calls, each with its own color', () => {
    const chart = groupQueues([queue('402', [null, 1, 0]), queue('401', [null, 2, 3])])

    expect(chart.series).toEqual([
      { id: '401', name: 'Queue 401', queueCount: 1, color: QUEUE_COLORS[0] },
      { id: '402', name: 'Queue 402', queueCount: 1, color: QUEUE_COLORS[1] },
    ])
    expect(chart.rows).toEqual([
      { time: 0, calls: null, values: [null, null] },
      { time: HOUR, calls: 3, values: [2, 1] },
      { time: 2 * HOUR, calls: 3, values: [3, 0] },
    ])
  })

  it('should order the queues with the same calls by number', () => {
    const chart = groupQueues([queue('1000', [1]), queue('99', [1]), queue('900', [1])])

    expect(chart.series.map((series) => series.id)).toEqual(['99', '900', '1000'])
  })

  it('should show every queue up to the maximum', () => {
    const queues = Array.from({ length: MAX_QUEUE_SERIES }, (_, index) =>
      queue(`40${index}`, [index + 1]),
    )
    const chart = groupQueues(queues)

    expect(chart.series).toHaveLength(MAX_QUEUE_SERIES)
    expect(chart.series.map((series) => series.color)).toEqual(QUEUE_COLORS)
    expect(chart.series.some((series) => series.id === OTHER_QUEUES_ID)).toBe(false)
  })

  it('should fold the queues with fewer calls into the other queues', () => {
    const queues = Array.from({ length: 8 }, (_, index) => queue(`40${index}`, [8 - index, 1]))
    const chart = groupQueues(queues)

    expect(chart.series).toHaveLength(MAX_QUEUE_SERIES)
    expect(chart.series.slice(0, 5).map((series) => series.id)).toEqual([
      '400',
      '401',
      '402',
      '403',
      '404',
    ])
    expect(chart.series[5]).toEqual({
      id: OTHER_QUEUES_ID,
      name: null,
      queueCount: 3,
      color: OTHER_QUEUES_COLOR,
    })
    expect(chart.rows[0].values).toEqual([8, 7, 6, 5, 4, 3 + 2 + 1])
    expect(chart.rows[1]).toEqual({ time: HOUR, calls: 8, values: [1, 1, 1, 1, 1, 3] })
  })

  it('should keep the color of a queue when another period is shown', () => {
    const chart = groupQueues([queue('401', [0, 0, 9]), queue('402', [5, 0, 0])])

    expect(summarizeQueues(chart, chart.rows.slice(0, 1)).map((series) => series.color)).toEqual(
      chart.series.map((series) => series.color),
    )
  })

  it('should give no series and no rows without queues', () => {
    expect(groupQueues([])).toEqual({ series: [], rows: [] })
  })

  it('should read the hours of every queue, also when a queue misses one', () => {
    const short: QueueCalls = { ...queue('402', [4]), total: 4 }
    const chart = groupQueues([queue('401', [1, 2]), short])

    expect(chart.rows).toEqual([
      { time: 0, calls: 5, values: [4, 1] },
      { time: HOUR, calls: 2, values: [null, 2] },
    ])
  })
})

describe('summarizeQueues', () => {
  it('should count the calls and the busiest hour of each queue in the rows shown', () => {
    const chart = groupQueues([queue('401', [null, 2, 3, 1]), queue('402', [null, 1, 0, 0])])

    expect(summarizeQueues(chart, chart.rows.slice(0, 3))).toEqual([
      { ...chart.series[0], total: 5, peak: { time: 2 * HOUR, calls: 3 } },
      { ...chart.series[1], total: 1, peak: { time: HOUR, calls: 1 } },
    ])
    expect(summarizeQueues(chart, chart.rows.slice(0, 1))).toEqual([
      { ...chart.series[0], total: 0, peak: null },
      { ...chart.series[1], total: 0, peak: null },
    ])
  })
})

describe('escapeHtml', () => {
  it('should escape the names of the queues for the tooltip', () => {
    expect(escapeHtml(`<img src=x onerror="alert('x')"> & co`)).toBe(
      '&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt; &amp; co',
    )
  })
})
