//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { useQueryCache, type EntryKey } from '@pinia/colada'
import {
  loadFromDashboardOverview,
  type DashboardOverview,
  type DashboardOverviewPart,
} from '@/lib/dashboard/overview'
import { usePermissions } from '@/queries/permissions/me'
import { useLoginStore } from '@/stores/login'

/**
 * Loads a dashboard card: from the shared overview while the card has no data
 * yet, from its own route afterwards.
 */
export const useDashboardFirstLoad = () => {
  const queryCache = useQueryCache()
  const loginStore = useLoginStore()
  const { can } = usePermissions()

  return <TPart extends DashboardOverviewPart>(
    key: EntryKey,
    part: TPart,
    single: () => Promise<NonNullable<DashboardOverview[TPart]>>,
  ): Promise<NonNullable<DashboardOverview[TPart]>> =>
    queryCache.getQueryData(key) === undefined && loginStore.isAuthenticated && can('dashboard')
      ? loadFromDashboardOverview(loginStore.credentials, part, single)
      : single()
}
