//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { type MaybeRefOrGetter, toValue } from 'vue'
import { defineQuery, useQuery, useQueryCache } from '@pinia/colada'
import {
  ADMIN_CANDIDATES_KEY,
  ADMINS_KEY,
  getAdminControl,
  searchAdminCandidates,
  withoutAdmin,
  withSavedAdmin,
  type AdminAccount,
  type AdminControl,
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

export const useAdminCandidates = (
  search: MaybeRefOrGetter<string>,
  enabled: MaybeRefOrGetter<boolean>,
) =>
  useQuery({
    key: () => [ADMIN_CANDIDATES_KEY, toValue(search)],
    enabled: () => toValue(enabled),
    query: ({ signal }) => searchAdminCandidates(toValue(search), signal),
    staleTime: 0,
  })

// Starts the reloads without waiting for them: a mutation that awaited them would stay loading
// for as long as the account provider takes to list its users.
export function useInvalidateAdmins() {
  const queryCache = useQueryCache()

  return () => {
    for (const key of [ADMINS_KEY, ADMIN_CANDIDATES_KEY, USER_ACCOUNTS_KEY]) {
      queryCache.invalidateQueries({ key: [key] }).catch(() => undefined)
    }
  }
}

// The list reads every account in the account provider and can take long: a change shows at once
// in the table, and the reload that follows only confirms it.
export function useAdminControlCache() {
  const queryCache = useQueryCache()
  const update = (change: (control: AdminControl) => AdminControl) => {
    const control = queryCache.getQueryData<AdminControl>([ADMINS_KEY])

    if (control) {
      queryCache.setQueryData([ADMINS_KEY], change(control))
    }
  }

  return {
    save: (admin: AdminAccount) => update((control) => withSavedAdmin(control, admin)),
    remove: (username: string) => update((control) => withoutAdmin(control, username)),
  }
}
