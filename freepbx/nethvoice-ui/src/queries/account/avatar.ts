//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { computed } from 'vue'
import { defineQuery, useQuery } from '@pinia/colada'
import { useObjectUrl } from '@vueuse/core'
import { AVATAR_KEY, getAvatar } from '@/lib/account/avatar'
import { useLoginStore } from '@/stores/login'

export const useAccountAvatar = defineQuery(() => {
  const loginStore = useLoginStore()

  const { state, asyncStatus, ...rest } = useQuery({
    key: () => [AVATAR_KEY, loginStore.username],
    enabled: () => loginStore.isAuthenticated,
    query: ({ signal }) => getAvatar(signal),
    staleTime: Infinity,
  })

  const url = useObjectUrl(() => state.value.data ?? undefined)
  const hasAvatar = computed(() => Boolean(state.value.data))

  return { state, asyncStatus, url, hasAvatar, ...rest }
})
