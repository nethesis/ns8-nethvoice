//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { ref } from 'vue'
import { defineStore } from 'pinia'
import { useStorage } from '@vueuse/core'

export const useSetupStore = defineStore('setup', () => {
  const country = useStorage('nethvoiceSetupCountry', '')
  const offeredTrunkKeys = useStorage<string[]>('nethvoiceSetupOfferedTrunks', [])
  const usersSynced = ref(false)

  const reset = () => {
    country.value = ''
    offeredTrunkKeys.value = []
    usersSynced.value = false
  }

  return { country, offeredTrunkKeys, usersSynced, reset }
})
