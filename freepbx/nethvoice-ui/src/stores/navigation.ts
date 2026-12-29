//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { ref } from 'vue'
import { defineStore } from 'pinia'

export const useNavigationStore = defineStore('navigation', () => {
  const pendingPath = ref<string | null>(null)

  const start = (path: string) => {
    pendingPath.value = path
  }

  const finish = (path: string) => {
    if (pendingPath.value === path) {
      pendingPath.value = null
    }
  }

  const fail = () => {
    pendingPath.value = null
  }

  return { pendingPath, start, finish, fail }
})
