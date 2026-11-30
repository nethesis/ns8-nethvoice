//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { defineQuery, useQuery } from '@pinia/colada'
import { API_KEYS_KEY, getApiKeys } from '@/lib/settings/apiKeys'
import { useLoginStore } from '@/stores/login'

export const useApiKeys = defineQuery(() => {
  const loginStore = useLoginStore()

  const { state, asyncStatus, ...rest } = useQuery({
    key: () => [API_KEYS_KEY, loginStore.username],
    enabled: () => loginStore.isAuthenticated,
    query: ({ signal }) => getApiKeys(signal),
  })

  return { state, asyncStatus, ...rest }
})
