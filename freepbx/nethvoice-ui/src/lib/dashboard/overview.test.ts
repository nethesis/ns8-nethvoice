//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiV2 } from '@/lib/api/v2'
import { ApiError } from '@/lib/api/errors'
import {
  DASHBOARD_OVERVIEW_REUSE_TIME,
  forgetDashboardOverview,
  loadFromDashboardOverview,
  parseDashboardOverview,
  readDashboardOverview,
} from './overview'

const RAW = {
  counters: { users: 3, trunks: 1, inbound_routes: 2, outbound_routes: 0 },
  groups: 2,
  calls: { total: 1, answered: 1, missed: 0, invalid: 0, calls_by_hour: [1] },
  system: { release: '1.2.3', uptime_seconds: 60, load_average: 0.5, memory_used_percent: 40 },
  phones: { provisioned: 1, pending: 0, unassigned: 0, failed: 0, unknown: 0, total: 1 },
  live_extensions: {},
  live_trunks: {},
  live_users: null,
}

const answer = (overview: unknown) => ({
  data: { code: 200, message: 'dashboard overview', data: { overview } },
  response: new Response(),
})

describe('parseDashboardOverview', () => {
  it('parses every part like its own route and keeps the missing ones null', () => {
    const overview = parseDashboardOverview(RAW, 1000)

    expect(overview.counters).toEqual({ users: 3, trunks: 1, inboundRoutes: 2, outboundRoutes: 0 })
    expect(overview.groups).toBe(2)
    expect(overview.calls).toEqual({
      total: 1,
      answered: 1,
      missed: 0,
      invalid: 0,
      callsByHour: [1],
    })
    expect(overview.phones?.total).toBe(1)
    expect(overview.system).not.toBeNull()
    expect(overview.liveExtensions).toEqual({ data: {}, fetchedAt: 1000 })
    expect(overview.liveUsers).toBeNull()
  })

  it('turns a part that does not parse into null', () => {
    const overview = parseDashboardOverview({ ...RAW, groups: -1, counters: { users: 'x' } }, 0)

    expect(overview.groups).toBeNull()
    expect(overview.counters).toBeNull()
    expect(overview.phones).not.toBeNull()
    expect(parseDashboardOverview(null, 0).system).toBeNull()
  })
})

describe('readDashboardOverview', () => {
  beforeEach(() => {
    forgetDashboardOverview()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    forgetDashboardOverview()
  })

  it('shares one request between the cards that load together', async () => {
    const get = vi.spyOn(apiV2, 'GET').mockResolvedValue(answer(RAW) as never)
    const session = {}

    const [first, second] = await Promise.all([
      readDashboardOverview(session),
      readDashboardOverview(session),
    ])

    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith('/dashboard/overview')
    expect(first).toBe(second)
  })

  it('asks again for another session and after the reuse time', async () => {
    vi.useFakeTimers()
    const get = vi.spyOn(apiV2, 'GET').mockResolvedValue(answer(RAW) as never)
    const session = {}

    await readDashboardOverview(session)
    await readDashboardOverview({})
    expect(get).toHaveBeenCalledTimes(2)

    await readDashboardOverview({})
    vi.advanceTimersByTime(DASHBOARD_OVERVIEW_REUSE_TIME)
    await readDashboardOverview(session)
    expect(get).toHaveBeenCalledTimes(4)
  })

  it('answers null when the overview cannot be read', async () => {
    vi.spyOn(apiV2, 'GET').mockRejectedValue(
      new ApiError({ status: 403, method: 'GET', url: '/v2/dashboard/overview', body: null }),
    )

    await expect(readDashboardOverview({})).resolves.toBeNull()
  })
})

describe('loadFromDashboardOverview', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    forgetDashboardOverview()
  })

  it('takes the part from the overview, or reads the route of the card when it is missing', async () => {
    vi.spyOn(apiV2, 'GET').mockResolvedValue(answer(RAW) as never)
    const session = {}
    const single = vi.fn(async () => ({ data: {}, fetchedAt: 5 }))

    await expect(loadFromDashboardOverview(session, 'groups', async () => 9)).resolves.toBe(2)
    await expect(loadFromDashboardOverview(session, 'liveUsers', single)).resolves.toEqual({
      data: {},
      fetchedAt: 5,
    })
    expect(single).toHaveBeenCalledTimes(1)
  })

  it('reads the route of the card when the overview fails', async () => {
    vi.spyOn(apiV2, 'GET').mockRejectedValue(new Error('offline'))

    await expect(loadFromDashboardOverview({}, 'groups', async () => 9)).resolves.toBe(9)
  })
})
