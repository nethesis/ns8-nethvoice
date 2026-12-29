//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { defineQuery, useQuery } from '@pinia/colada'
import { getOwnPasswordStatus, OWN_PASSWORD_KEY } from '@/lib/account/password'
import { useLoginStore } from '@/stores/login'

export const useOwnPasswordStatus = defineQuery(() => {
  const loginStore = useLoginStore()

  const { state, asyncStatus, ...rest } = useQuery({
    key: () => [OWN_PASSWORD_KEY, loginStore.username],
    enabled: () => loginStore.isAuthenticated,
    query: ({ signal }) => getOwnPasswordStatus(signal),
  })

  return { state, asyncStatus, ...rest }
})
