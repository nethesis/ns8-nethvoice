//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { RouteLocationRaw, RouteRecordNormalized, Router } from 'vue-router'

type ComponentLoader = () => Promise<unknown>

const isComponentLoader = (component: unknown): component is ComponentLoader =>
  typeof component === 'function' &&
  !('props' in component) &&
  !('displayName' in component) &&
  !('__vccOpts' in component)

const matchedRecords = (router: Router, to: RouteLocationRaw): RouteRecordNormalized[] => {
  try {
    return router.resolve(to).matched
  } catch {
    return []
  }
}

export const preloadRoute = (router: Router, to: RouteLocationRaw) => {
  for (const record of matchedRecords(router, to)) {
    for (const component of Object.values(record.components ?? {})) {
      if (isComponentLoader(component)) {
        component().catch(() => undefined)
      }
    }
  }
}
