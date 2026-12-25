//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { useQuery } from '@pinia/colada'
import {
  DASHBOARD_LIVE_KEY,
  getLiveExtensions,
  getLiveTrunks,
  getLiveUsers,
} from '@/lib/dashboard/live'
import type { DashboardOverview } from '@/lib/dashboard/overview'
import { usePermissions } from '@/queries/permissions/me'
import { useLoginStore } from '@/stores/login'
import { useDashboardFirstLoad } from './overview'

type LivePart = 'liveExtensions' | 'liveTrunks' | 'liveUsers'

const useDashboardLiveSource = <TPart extends LivePart>(
  source: string,
  part: TPart,
  load: (signal: AbortSignal) => Promise<NonNullable<DashboardOverview[TPart]>>,
) => {
  const loginStore = useLoginStore()
  const { can } = usePermissions()
  const firstLoad = useDashboardFirstLoad()

  const { state, asyncStatus, ...rest } = useQuery({
    key: () => [DASHBOARD_LIVE_KEY, source],
    enabled: () => loginStore.isAuthenticated && can('dashboard'),
    refetchOnWindowFocus: false,
    query: ({ signal }) => firstLoad([DASHBOARD_LIVE_KEY, source], part, () => load(signal)),
  })

  return { state, asyncStatus, ...rest }
}

export const useDashboardLiveExtensions = () =>
  useDashboardLiveSource('extensions', 'liveExtensions', getLiveExtensions)

export const useDashboardLiveTrunks = () =>
  useDashboardLiveSource('trunks', 'liveTrunks', getLiveTrunks)

export const useDashboardLiveUsers = () =>
  useDashboardLiveSource('users', 'liveUsers', getLiveUsers)
