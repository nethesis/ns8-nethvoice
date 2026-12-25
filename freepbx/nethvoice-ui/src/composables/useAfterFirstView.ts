//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { nextTick } from 'vue'
import { useQueryCache } from '@pinia/colada'

export const QUIET_QUERIES_LIMIT = 10_000

const QUIET_QUERIES_STEP = 100

const IDLE_TIMEOUT = 2000

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds)
  })

export const whenIdle = () =>
  new Promise<void>((resolve) => {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => resolve(), { timeout: IDLE_TIMEOUT })
      return
    }
    setTimeout(resolve, QUIET_QUERIES_STEP)
  })

export const useAfterFirstView = () => {
  const queryCache = useQueryCache()

  const isLoading = () =>
    queryCache.getEntries().some((entry) => entry.asyncStatus.value === 'loading')

  return async () => {
    await nextTick()
    const deadline = Date.now() + QUIET_QUERIES_LIMIT

    while (isLoading() && Date.now() < deadline) {
      await wait(QUIET_QUERIES_STEP)
    }
    await whenIdle()
  }
}
