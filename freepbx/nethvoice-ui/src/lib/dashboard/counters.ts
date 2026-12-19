//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { apiV2, unwrap } from '@/lib/api/v2'
import { parseGroups } from '@/lib/groups/groups'

export const DASHBOARD_COUNTER_KEY = 'dashboardCounter'

export const DASHBOARD_COUNTERS_KEY = 'dashboardCounters'

export const DASHBOARD_COUNTERS_REFRESH_INTERVAL = 60000

export const DASHBOARD_COUNTERS_STALE_TIME = DASHBOARD_COUNTERS_REFRESH_INTERVAL / 2

export const DASHBOARD_COUNTER_IDS = [
  'users',
  'groups',
  'physicalPhones',
  'trunks',
  'inboundRoutes',
  'outboundRoutes',
] as const

export type DashboardCounterId = (typeof DASHBOARD_COUNTER_IDS)[number]

const CountSchema = v.pipe(v.number(), v.integer(), v.minValue(0))

export const parseCount = (raw: unknown): number => v.parse(CountSchema, raw)

export type FetchedDashboardCounterId = Exclude<DashboardCounterId, 'physicalPhones'>

export type SharedDashboardCounterId = Exclude<FetchedDashboardCounterId, 'groups'>

export type DashboardCounters = Record<SharedDashboardCounterId, number>

const CountersSchema = v.object({
  users: CountSchema,
  trunks: CountSchema,
  inbound_routes: CountSchema,
  outbound_routes: CountSchema,
})

export const parseDashboardCounters = (raw: unknown): DashboardCounters => {
  const counters = v.parse(CountersSchema, raw)

  return {
    users: counters.users,
    trunks: counters.trunks,
    inboundRoutes: counters.inbound_routes,
    outboundRoutes: counters.outbound_routes,
  }
}

export const getDashboardCounters = async (signal?: AbortSignal): Promise<DashboardCounters> =>
  parseDashboardCounters(unwrap(await apiV2.GET('/dashboard/counters', { signal })).counters)

export const getGroupsCounter = async (signal?: AbortSignal): Promise<number> =>
  parseGroups(unwrap(await apiV2.GET('/groups', { signal })).groups).length
