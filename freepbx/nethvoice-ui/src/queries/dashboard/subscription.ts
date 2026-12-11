//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { defineQuery, useQuery } from '@pinia/colada'
import { DASHBOARD_COUNTERS_STALE_TIME } from '@/lib/dashboard/counters'
import { DASHBOARD_SUBSCRIPTION_KEY, getDashboardSubscription } from '@/lib/dashboard/subscription'
import { useSessionUsable } from '@/queries/permissions/me'

export const useDashboardSubscription = defineQuery(() => {
  const sessionUsable = useSessionUsable()

  const { state, asyncStatus, ...rest } = useQuery({
    key: () => [DASHBOARD_SUBSCRIPTION_KEY],
    enabled: sessionUsable,
    staleTime: DASHBOARD_COUNTERS_STALE_TIME,
    refetchOnWindowFocus: false,
    query: ({ signal }) => getDashboardSubscription(signal),
  })

  return { state, asyncStatus, ...rest }
})
