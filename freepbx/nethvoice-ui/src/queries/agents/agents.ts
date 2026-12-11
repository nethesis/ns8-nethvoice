//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { defineQuery, useQuery } from '@pinia/colada'
import { AGENTS_KEY, getAgentsAvailability, request } from '@/lib/agents/api'
import type { Agent, Catalog, Trunk } from '@/lib/agents/types'
import { AGENTS_SECTION } from '@/lib/permissions/permissions'
import { usePermissions } from '@/queries/permissions/me'
import { useLoginStore } from '@/stores/login'

export const AGENTS_ACCESS_KEY = [AGENTS_KEY, 'access'] as const
export const AGENT_PROFILES_KEY = [AGENTS_KEY, 'profiles'] as const
export const AGENT_PROFILE_KEY = [AGENTS_KEY, 'profile'] as const
export const AGENT_TRUNKS_KEY = [AGENTS_KEY, 'trunks'] as const
export const AGENTS_CATALOG_KEY = [AGENTS_KEY, 'catalog'] as const
export const AGENT_DESTINATIONS_KEY = [AGENTS_KEY, 'destinations'] as const
export const AGENT_RUNS_KEY = [AGENTS_KEY, 'runs'] as const
export const AGENT_MONITORING_KEY = [AGENTS_KEY, 'monitoring'] as const

export const AGENTS_STALE_TIME = 10_000

// Whether the voice agents service is installed (GET /agents/access answers 404 when it is not)
// changes only with the configuration of the cluster: asked once per session, not at every page
// that the router guard checks. A new sign-in or a reload asks again.
export const AGENTS_AVAILABILITY_STALE_TIME = Number.POSITIVE_INFINITY

export const useAgentsAvailability = defineQuery(() => {
  const loginStore = useLoginStore()
  const { can } = usePermissions()

  const { state, asyncStatus, ...rest } = useQuery({
    key: () => [...AGENTS_ACCESS_KEY, loginStore.username],
    enabled: () => loginStore.isAuthenticated && can(AGENTS_SECTION),
    query: ({ signal }) => getAgentsAvailability(signal),
    staleTime: AGENTS_AVAILABILITY_STALE_TIME,
    refetchOnWindowFocus: false,
  })

  return { state, asyncStatus, ...rest }
})

export const loadAgentsAvailability = async (): Promise<boolean> => {
  const { state, refresh } = useAgentsAvailability()
  const refreshed = await refresh().catch(() => state.value)
  return refreshed.data === true
}

export const useAgentProfiles = defineQuery(() => {
  const loginStore = useLoginStore()

  const { state, asyncStatus, ...rest } = useQuery({
    key: () => [...AGENT_PROFILES_KEY],
    enabled: () => loginStore.isAuthenticated,
    query: async ({ signal }) => ({
      items: (
        await request<{ profiles: Agent[] }>('GET', '/profiles', undefined, undefined, signal)
      ).profiles,
    }),
    staleTime: AGENTS_STALE_TIME,
  })

  return { state, asyncStatus, ...rest }
})

export const useAgentTrunks = defineQuery(() => {
  const loginStore = useLoginStore()

  const { state, asyncStatus, ...rest } = useQuery({
    key: () => [...AGENT_TRUNKS_KEY],
    enabled: () => loginStore.isAuthenticated,
    query: async ({ signal }) => ({
      items: (await request<{ trunks: Trunk[] }>('GET', '/trunks', undefined, undefined, signal))
        .trunks,
    }),
    staleTime: AGENTS_STALE_TIME,
  })

  return { state, asyncStatus, ...rest }
})

export const useAgentsCatalog = defineQuery(() => {
  const loginStore = useLoginStore()

  const { state, asyncStatus, ...rest } = useQuery({
    key: () => [...AGENTS_CATALOG_KEY],
    enabled: () => loginStore.isAuthenticated,
    query: async ({ signal }) =>
      (await request<{ catalog: Catalog }>('GET', '/catalog', undefined, undefined, signal))
        .catalog,
    staleTime: AGENTS_STALE_TIME,
  })

  return { state, asyncStatus, ...rest }
})

export const agentProfileKey = (id: string) => [...AGENT_PROFILE_KEY, id]

export const useAgentProfile = (id: () => string) => {
  const loginStore = useLoginStore()

  return useQuery({
    key: () => agentProfileKey(id()),
    enabled: () => loginStore.isAuthenticated && !!id(),
    query: async ({ signal }) =>
      (
        await request<{ profile: Agent }>(
          'GET',
          `/profiles/${encodeURIComponent(id())}`,
          undefined,
          undefined,
          signal,
        )
      ).profile,
    staleTime: AGENTS_STALE_TIME,
    refetchOnWindowFocus: false,
  })
}
