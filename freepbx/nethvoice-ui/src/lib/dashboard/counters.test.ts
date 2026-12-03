//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest'
import { apiV2 } from '@/lib/api/v2'
import {
  getDashboardCounters,
  getGroupsCounter,
  parseCount,
  parseDashboardCounters,
} from './counters'

vi.mock('@/lib/api/v2', () => ({
  apiV2: { GET: vi.fn() },
  unwrap: (result: { data: { data: unknown } }) => result.data.data,
}))

const envelope = (data: unknown) => ({ data: { code: 200, message: 'success', data } })

describe('parseCount', () => {
  it('should accept a non-negative integer', () => {
    expect(parseCount(4)).toBe(4)
    expect(parseCount(0)).toBe(0)
  })

  it('should reject anything else', () => {
    expect(() => parseCount('4')).toThrow()
    expect(() => parseCount(-1)).toThrow()
    expect(() => parseCount(undefined)).toThrow()
  })
})

describe('parseDashboardCounters', () => {
  it('should read the counters of the dashboard', () => {
    expect(
      parseDashboardCounters({ users: 4, trunks: 2, inbound_routes: 3, outbound_routes: 1 }),
    ).toEqual({ users: 4, trunks: 2, inboundRoutes: 3, outboundRoutes: 1 })
  })

  it('should reject a missing or negative counter', () => {
    expect(() => parseDashboardCounters({ users: 4, trunks: 2, inbound_routes: 3 })).toThrow()
    expect(() =>
      parseDashboardCounters({ users: -1, trunks: 2, inbound_routes: 3, outbound_routes: 1 }),
    ).toThrow()
  })
})

describe('dashboard counter requests', () => {
  it('should read all the counters with one request', async () => {
    vi.mocked(apiV2.GET).mockResolvedValue(
      envelope({
        counters: { users: 4, trunks: 2, inbound_routes: 3, outbound_routes: 1 },
      }) as never,
    )

    await expect(getDashboardCounters()).resolves.toEqual({
      users: 4,
      trunks: 2,
      inboundRoutes: 3,
      outboundRoutes: 1,
    })
    expect(apiV2.GET).toHaveBeenCalledWith('/dashboard/counters', { signal: undefined })
  })

  it('should count the groups from the group list', async () => {
    vi.mocked(apiV2.GET).mockResolvedValue(
      envelope({
        groups: [
          { id: 1, name: 'Support' },
          { id: 3, name: 'Sales' },
        ],
      }) as never,
    )

    await expect(getGroupsCounter()).resolves.toBe(2)
    expect(apiV2.GET).toHaveBeenCalledWith('/groups', { signal: undefined })
  })
})
