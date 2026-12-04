//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { RouteLocationRaw, Router } from 'vue-router'

export const leaveEditor = (
  router: Pick<Router, 'back' | 'push' | 'replace' | 'resolve'>,
  location: RouteLocationRaw,
  fallback: 'push' | 'replace' = 'replace',
  previous: unknown = typeof window === 'undefined' ? undefined : window.history.state?.back,
) => {
  if (typeof previous === 'string' && previous === router.resolve(location).fullPath) {
    router.back()
    return
  }
  return fallback === 'push' ? router.push(location) : router.replace(location)
}
