//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiV2 } from '@/lib/api/v2'
import {
  CALLS_RANGE_HOURS,
  CALLS_RANGES,
  getDashboardCallsHistory,
  isHistoryPartial,
  normalizeCallsRange,
  parseCallsHistory,
  parseCallsSummary,
  readCallsRange,
  saveCallsRange,
} from './calls'

vi.mock('@/lib/api/v2', () => ({
  apiV2: { GET: vi.fn() },
  unwrap: (result: { data: { data: unknown } }) => result.data.data,
}))

describe('parseCallsSummary', () => {
  it('should read the outcomes and the incoming calls by hour', () => {
    expect(
      parseCallsSummary({
        total: 4,
        answered: 2,
        missed: 1,
        invalid: 1,
        calls_by_hour: [0, 3],
      }),
    ).toEqual({ total: 4, answered: 2, missed: 1, invalid: 1, callsByHour: [0, 3] })
  })

  it('should reject negative counts and more than 24 hours', () => {
    const valid = { total: 0, answered: 0, missed: 0, invalid: 0, calls_by_hour: [] }

    expect(() => parseCallsSummary({ ...valid, missed: -1 })).toThrow()
    expect(() => parseCallsSummary({ ...valid, calls_by_hour: Array(25).fill(0) })).toThrow()
  })
})

const HISTORY = {
  total: 1,
  answered: 1,
  missed: 0,
  invalid: 0,
  calls_by_hour: [1],
  range: '24h',
  history_start: 1_763_290_800,
  queue_count: 3,
  series_start: 1_763_290_800,
  queues: [
    {
      id: '401',
      name: 'Sales',
      total: 2.5,
      series: [{ time: 1_763_290_800, calls: 2.5 }],
    },
    {
      id: '409',
      name: null,
      total: 1,
      series: [{ time: 1_763_298_000, calls: 1 }],
    },
  ],
}

const hourly = (calls: Record<number, number | null>) =>
  Array.from({ length: 24 }, (_, index) => ({
    time: (1_763_290_800 + index * 3600) * 1000,
    calls: calls[index] ?? 0,
  }))

describe('parseCallsHistory', () => {
  it('should read the range, the start of the history and one point per hour of each queue in milliseconds', () => {
    expect(parseCallsHistory(HISTORY)).toEqual({
      range: '24h',
      historyStart: 1_763_290_800_000,
      queueCount: 3,
      queues: [
        { id: '401', name: 'Sales', total: 2.5, series: hourly({ 0: 2.5 }) },
        { id: '409', name: null, total: 1, series: hourly({ 2: 1 }) },
      ],
    })
  })

  it('should leave unknown the hours that ended before the history', () => {
    const history = parseCallsHistory({ ...HISTORY, history_start: 1_763_294_400 + 1800 })

    expect(history.queues[1].series.slice(0, 3).map(({ calls }) => calls)).toEqual([null, 0, 1])
    expect(history.queues[1].series).toHaveLength(24)
  })

  it('should not expose the calls of today', () => {
    expect(parseCallsHistory(HISTORY)).not.toHaveProperty('total')
  })

  it('should accept a history without data and without queues', () => {
    const empty = parseCallsHistory({
      ...HISTORY,
      history_start: null,
      queue_count: 0,
      series_start: null,
      queues: [],
    })

    expect(empty.historyStart).toBeNull()
    expect(empty.queues).toEqual([])
    expect(empty.queueCount).toBe(0)
  })

  it('should treat a blank queue name as no name', () => {
    const [queue] = HISTORY.queues

    expect(
      parseCallsHistory({ ...HISTORY, queues: [{ ...queue, name: '  ' }] }).queues[0].name,
    ).toBeNull()
  })

  it('should reject an unknown range, hours without calls, a queue without number and missing queues', () => {
    const [queue] = HISTORY.queues

    expect(() => parseCallsHistory({ ...HISTORY, range: '1h' })).toThrow()
    expect(() =>
      parseCallsHistory({
        ...HISTORY,
        queues: [{ ...queue, series: [{ time: 1_763_290_800, calls: -1 }] }],
      }),
    ).toThrow()
    expect(() =>
      parseCallsHistory({
        ...HISTORY,
        queues: [{ ...queue, series: [{ time: 1_763_290_800, calls: 0 }] }],
      }),
    ).toThrow()
    expect(() => parseCallsHistory({ ...HISTORY, series_start: undefined })).toThrow()
    expect(() => parseCallsHistory({ ...HISTORY, queues: [{ ...queue, id: '' }] })).toThrow()
    expect(() => parseCallsHistory({ ...HISTORY, queues: undefined })).toThrow()
    expect(() => parseCallsHistory({ ...HISTORY, queue_count: undefined })).toThrow()
    expect(() => parseCallsHistory({ ...HISTORY, series: [], queues: undefined })).toThrow()
  })
})

describe('getDashboardCallsHistory', () => {
  it('should always request the last 15 days', async () => {
    vi.mocked(apiV2.GET).mockResolvedValue({
      data: { code: 200, message: 'calls of today', data: { calls: HISTORY } },
    } as never)

    await expect(getDashboardCallsHistory()).resolves.toMatchObject({ range: '24h' })
    expect(apiV2.GET).toHaveBeenCalledWith('/dashboard/calls', {
      params: { query: { range: '15d' } },
      signal: undefined,
    })
  })
})

describe('isHistoryPartial', () => {
  const history = parseCallsHistory(HISTORY)

  it('should be partial when the history starts after the first hour of the period', () => {
    expect(isHistoryPartial({ ...history, historyStart: history.queues[0].series[1].time })).toBe(
      true,
    )
  })

  it('should not be partial when the history covers the period, is empty or has no queues', () => {
    expect(isHistoryPartial(history)).toBe(false)
    expect(isHistoryPartial({ ...history, historyStart: null })).toBe(false)
    expect(isHistoryPartial({ ...history, queues: [] })).toBe(false)
  })
})

describe('normalizeCallsRange', () => {
  it('should keep a known period and fall back to the last 15 days', () => {
    expect(normalizeCallsRange('24h')).toBe('24h')
    expect(normalizeCallsRange('7d')).toBe('7d')
    expect(normalizeCallsRange('30d')).toBe('15d')
    expect(normalizeCallsRange(undefined)).toBe('15d')
    expect(normalizeCallsRange(['7d'])).toBe('15d')
  })

  it('should give the hours of every period', () => {
    expect(CALLS_RANGES.map((range) => CALLS_RANGE_HOURS[range])).toEqual([24, 168, 360])
  })
})

describe('readCallsRange and saveCallsRange', () => {
  const preferencesOf = (username: string) =>
    JSON.parse(localStorage.getItem(`preferences-${username}`) || '{}')

  beforeEach(() => {
    localStorage.clear()
  })

  it('should save the period of a user and read it back', () => {
    saveCallsRange('24h', 'admin')

    expect(preferencesOf('admin').dashboardCallsRange).toBe('24h')
    expect(readCallsRange('admin')).toBe('24h')
    expect(readCallsRange('other')).toBe('15d')
  })

  it('should neither read nor save without a user', () => {
    saveCallsRange('7d', '')

    expect(localStorage.length).toBe(0)
    expect(readCallsRange('')).toBe('15d')
  })

  it('should ignore an unknown period and a storage that fails', () => {
    localStorage.setItem('preferences-admin', JSON.stringify({ dashboardCallsRange: '1y' }))
    expect(readCallsRange('admin')).toBe('15d')

    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded')
    })
    try {
      expect(readCallsRange('admin')).toBe('15d')
      expect(() => saveCallsRange('7d', 'admin')).not.toThrow()
    } finally {
      getItem.mockRestore()
      setItem.mockRestore()
    }
  })
})
