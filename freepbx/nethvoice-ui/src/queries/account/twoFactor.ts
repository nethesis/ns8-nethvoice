//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { defineQuery, useQuery } from '@pinia/colada'
import { getTwoFactorStatus, TWO_FACTOR_KEY } from '@/lib/account/twoFactor'
import { useLoginStore } from '@/stores/login'

export const useTwoFactorStatus = defineQuery(() => {
  const loginStore = useLoginStore()

  const { state, asyncStatus, ...rest } = useQuery({
    key: () => [TWO_FACTOR_KEY, loginStore.username],
    enabled: () => loginStore.isAuthenticated,
    query: ({ signal }) => getTwoFactorStatus(signal),
  })

  return { state, asyncStatus, ...rest }
})
