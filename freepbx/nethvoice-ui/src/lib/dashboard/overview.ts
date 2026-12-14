//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { apiV2, unwrap } from '@/lib/api/v2'
import { parseCallsSummary, type CallsSummary } from '@/lib/dashboard/calls'
import {
  parseCount,
  parseDashboardCounters,
  type DashboardCounters,
} from '@/lib/dashboard/counters'
import {
  parseCtiExtensions,
  parseCtiTrunks,
  parseCtiUsers,
  type CtiExtensions,
  type CtiTrunks,
  type CtiUsers,
  type LiveSnapshot,
} from '@/lib/dashboard/live'
import { parsePhoneStatusSummary, type PhoneStatusSummary } from '@/lib/dashboard/phones'
import { parseSystemInfo, type DashboardSystemInfo } from '@/lib/dashboard/system'

// The first load of the dashboard reads every card in one request; the
// refreshes and the polling read each card from its own route.

/** How long a settled overview still serves the cards that start late, such as those of a plan. */
export const DASHBOARD_OVERVIEW_REUSE_TIME = 5000

export type DashboardOverview = {
  counters: DashboardCounters | null
  groups: number | null
  calls: CallsSummary | null
  system: DashboardSystemInfo | null
  phones: PhoneStatusSummary | null
  liveExtensions: LiveSnapshot<CtiExtensions> | null
  liveTrunks: LiveSnapshot<CtiTrunks> | null
  liveUsers: LiveSnapshot<CtiUsers> | null
}

export type DashboardOverviewPart = keyof DashboardOverview

const parsePart = <TData>(raw: unknown, parse: (raw: unknown) => TData): TData | null => {
  if (raw === null || raw === undefined) {
    return null
  }
  try {
    return parse(raw)
  } catch {
    return null
  }
}

export const parseDashboardOverview = (raw: unknown, fetchedAt: number): DashboardOverview => {
  const parts = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const snapshot =
    <TData>(parse: (raw: unknown) => TData) =>
    (value: unknown): LiveSnapshot<TData> => ({ data: parse(value), fetchedAt })

  return {
    counters: parsePart(parts.counters, parseDashboardCounters),
    groups: parsePart(parts.groups, parseCount),
    calls: parsePart(parts.calls, parseCallsSummary),
    system: parsePart(parts.system, parseSystemInfo),
    phones: parsePart(parts.phones, parsePhoneStatusSummary),
    liveExtensions: parsePart(parts.live_extensions, snapshot(parseCtiExtensions)),
    liveTrunks: parsePart(parts.live_trunks, snapshot(parseCtiTrunks)),
    liveUsers: parsePart(parts.live_users, snapshot(parseCtiUsers)),
  }
}

export const getDashboardOverview = async (): Promise<DashboardOverview> =>
  parseDashboardOverview(unwrap(await apiV2.GET('/dashboard/overview')).overview, Date.now())

type SharedOverview = {
  session: unknown
  promise: Promise<DashboardOverview | null>
  settledAt: number | null
}

let shared: SharedOverview | null = null

/**
 * One overview request shared by the cards that load together. A request that
 * fails answers null, so each card reads its own route.
 */
export const readDashboardOverview = (session: unknown): Promise<DashboardOverview | null> => {
  const reusable =
    shared !== null &&
    shared.session === session &&
    (shared.settledAt === null || Date.now() - shared.settledAt < DASHBOARD_OVERVIEW_REUSE_TIME)

  if (reusable && shared) {
    return shared.promise
  }
  const entry: SharedOverview = { session, promise: Promise.resolve(null), settledAt: null }

  entry.promise = getDashboardOverview()
    .catch(() => null)
    .finally(() => {
      entry.settledAt = Date.now()
    })
  shared = entry
  return entry.promise
}

export const forgetDashboardOverview = () => {
  shared = null
}

/** The part of the shared overview, or the answer of the card's own route when the part is missing. */
export const loadFromDashboardOverview = async <TPart extends DashboardOverviewPart>(
  session: unknown,
  part: TPart,
  single: () => Promise<NonNullable<DashboardOverview[TPart]>>,
): Promise<NonNullable<DashboardOverview[TPart]>> => {
  const overview = await readDashboardOverview(session)
  const value = overview?.[part]

  return value !== null && value !== undefined ? value : single()
}
