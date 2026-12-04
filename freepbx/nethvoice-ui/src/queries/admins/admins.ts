//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { defineQuery, useQuery, useQueryCache } from '@pinia/colada'
import {
  ADMINS_KEY,
  applyAdminAccess,
  getAdminControl,
  type AdminControl,
  type AdminGrant,
} from '@/lib/admins/admins'
import { USER_ACCOUNTS_KEY } from '@/lib/users/accounts'
import { usePermissions } from '@/queries/permissions/me'
import { useLoginStore } from '@/stores/login'

export const useAdminControl = defineQuery(() => {
  const loginStore = useLoginStore()
  const { isSuperadmin } = usePermissions()

  const { state, asyncStatus, ...rest } = useQuery({
    key: () => [ADMINS_KEY],
    enabled: () => loginStore.isAuthenticated && isSuperadmin.value,
    query: () => getAdminControl(),
  })

  return { state, asyncStatus, ...rest }
})

export function useInvalidateAdmins() {
  const queryCache = useQueryCache()

  return () =>
    Promise.all(
      [ADMINS_KEY, USER_ACCOUNTS_KEY].map((key) => queryCache.invalidateQueries({ key: [key] })),
    )
}

export function useApplyAdminAccess() {
  const queryCache = useQueryCache()

  return (username: string, granted: readonly AdminGrant[], readOnly: boolean): boolean => {
    let applied = false
    queryCache.cancelQueries({ key: [ADMINS_KEY] })
    queryCache.setQueryData<AdminControl | undefined>([ADMINS_KEY], (control) => {
      const changed = control ? applyAdminAccess(control, username, granted, readOnly) : control
      applied = changed !== control
      return changed
    })
    return applied
  }
}
