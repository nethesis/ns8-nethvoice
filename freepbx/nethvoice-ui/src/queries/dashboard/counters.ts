//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import {
  DASHBOARD_COUNTER_KEY,
  DASHBOARD_COUNTERS_KEY,
  DASHBOARD_COUNTERS_STALE_TIME,
  getDashboardCounters,
  getGroupsCounter,
  type DashboardCounterId,
} from '@/lib/dashboard/counters'
import { useLoginStore } from '@/stores/login'
import { useDashboardFirstLoad } from './overview'
import { useDashboardPhones } from './phones'

export const useDashboardCounter = (id: DashboardCounterId) => {
  if (id === 'physicalPhones') {
    const { state, ...rest } = useDashboardPhones(() => true)

    return {
      ...rest,
      state: computed(() => ({ ...state.value, data: state.value.data?.total })),
    }
  }

  const loginStore = useLoginStore()
  const firstLoad = useDashboardFirstLoad()

  if (id === 'groups') {
    const { state, asyncStatus, ...rest } = useQuery({
      key: () => [DASHBOARD_COUNTER_KEY, id],
      enabled: () => loginStore.isAuthenticated,
      staleTime: DASHBOARD_COUNTERS_STALE_TIME,
      refetchOnWindowFocus: false,
      query: ({ signal }) =>
        firstLoad([DASHBOARD_COUNTER_KEY, id], 'groups', () => getGroupsCounter(signal)),
    })

    return { state, asyncStatus, ...rest }
  }

  const { state, asyncStatus, ...rest } = useQuery({
    key: () => [DASHBOARD_COUNTERS_KEY],
    enabled: () => loginStore.isAuthenticated,
    staleTime: DASHBOARD_COUNTERS_STALE_TIME,
    refetchOnWindowFocus: false,
    query: ({ signal }) =>
      firstLoad([DASHBOARD_COUNTERS_KEY], 'counters', () => getDashboardCounters(signal)),
  })

  return {
    ...rest,
    asyncStatus,
    state: computed(() => ({ ...state.value, data: state.value.data?.[id] })),
  }
}
