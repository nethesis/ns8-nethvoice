//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { RouteLocationNormalized, RouterScrollBehavior } from 'vue-router'

export const SCROLL_RESTORE_TIMEOUT = 3000

const visitedPositions = new Map<string, number>()

export const rememberScrollPosition = (from: RouteLocationNormalized) => {
  if (from.matched.length > 0) {
    visitedPositions.set(from.fullPath, window.scrollY)
  }
}

export const forgetScrollPositions = () => {
  visitedPositions.clear()
}

const maxScrollTop = () => document.documentElement.scrollHeight - window.innerHeight

export const waitForScrollableHeight = (top: number, timeout = SCROLL_RESTORE_TIMEOUT) =>
  new Promise<void>((resolve) => {
    const deadline = Date.now() + timeout

    const check = () => {
      if (maxScrollTop() >= top || Date.now() >= deadline) {
        resolve()
        return
      }
      requestAnimationFrame(check)
    }
    check()
  })

export const scrollBehavior: RouterScrollBehavior = async (to, from, savedPosition) => {
  const top =
    savedPosition?.top ??
    (to.fullPath !== from.fullPath ? visitedPositions.get(to.fullPath) : undefined)

  if (top === undefined || top <= 0) {
    return to.fullPath === from.fullPath ? false : { top: 0 }
  }
  await waitForScrollableHeight(top)
  return { top, left: savedPosition?.left ?? 0 }
}
