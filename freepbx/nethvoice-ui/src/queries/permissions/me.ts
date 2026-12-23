//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { computed } from 'vue'
import { defineQuery, useQuery } from '@pinia/colada'
import {
  canAccess,
  canWrite,
  getMe,
  isReadOnlyAdmin,
  isSuperadmin,
  ME_KEY,
  type Me,
  type Permission,
  type Section,
} from '@/lib/permissions/permissions'
import { useLoginStore } from '@/stores/login'

export const ME_STALE_TIME = 60_000

export const useMe = defineQuery(() => {
  const loginStore = useLoginStore()

  const { state, asyncStatus, ...rest } = useQuery({
    key: () => [ME_KEY, loginStore.username],
    enabled: () => loginStore.isAuthenticated,
    query: ({ signal }) => getMe(signal),
    staleTime: ME_STALE_TIME,
    refetchOnWindowFocus: true,
  })

  return { state, asyncStatus, ...rest }
})

// Whether the queries of the app can run: the session is signed in and its permissions are known
// to need no two-factor enrollment, during which the server refuses every other route.
export const useSessionUsable = () => {
  const loginStore = useLoginStore()
  const { state } = useMe()

  return () =>
    loginStore.isAuthenticated &&
    state.value.data !== undefined &&
    !state.value.data.twoFactorSetupRequired
}

export const usePermissions = () => {
  const { state } = useMe()
  const permissions = computed<Permission[]>(() => state.value.data?.permissions ?? [])
  const readOnly = computed<Section[]>(() => state.value.data?.readOnly ?? [])

  return {
    permissions,
    readOnly,
    isSuperadmin: computed(() => isSuperadmin(permissions.value)),
    isReadOnlyAdmin: computed(() => isReadOnlyAdmin(permissions.value, readOnly.value)),
    hasFreepbxAccess: computed(
      () => !!state.value.data?.freepbxAccess && !state.value.data.twoFactorSetupRequired,
    ),
    can: (permission: Permission) => canAccess(permissions.value, permission),
    canWrite: (section: Section) => canWrite(permissions.value, readOnly.value, section),
  }
}

export const useSectionReadOnly = (section: Section) => {
  const { state } = useMe()

  return computed(() => {
    const me = state.value.data
    return me !== undefined && !canWrite(me.permissions, me.readOnly, section)
  })
}

// A new read started while waiting (an invalidation) aborts the awaited one, which then answers
// with the old state: wait for the read that replaced it.
const MAX_SUPERSEDED_READS = 3

export const loadMe = async (): Promise<Me | undefined> => {
  const { refresh, asyncStatus } = useMe()
  let state = await refresh()

  for (let read = 0; read < MAX_SUPERSEDED_READS && asyncStatus.value === 'loading'; read++) {
    state = await refresh()
  }
  return state.data
}
