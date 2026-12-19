//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { defineComponent } from 'vue'
import { preloadRoute } from './routePreload'

const Shell = defineComponent({ template: '<router-view />' })

const setup = () => {
  const loadUsers = vi.fn(() => Promise.resolve({ default: Shell }))
  const loadBroken = vi.fn(() => Promise.reject(new Error('offline')))
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/',
        component: Shell,
        children: [
          { path: 'users', name: 'users', component: loadUsers },
          { path: 'broken', name: 'broken', component: loadBroken },
        ],
      },
    ],
  })
  return { router, loadUsers, loadBroken }
}

describe('preloadRoute', () => {
  it('loads the lazy views of the destination only', () => {
    const { router, loadUsers, loadBroken } = setup()

    preloadRoute(router, { name: 'users' })

    expect(loadUsers).toHaveBeenCalledTimes(1)
    expect(loadBroken).not.toHaveBeenCalled()
  })

  it('ignores a view that cannot be loaded', async () => {
    const { router, loadBroken } = setup()

    expect(() => preloadRoute(router, '/broken')).not.toThrow()
    await Promise.resolve()
    expect(loadBroken).toHaveBeenCalledTimes(1)
  })

  it('ignores a destination that does not exist', () => {
    const { router, loadUsers } = setup()

    expect(() => preloadRoute(router, { name: 'missing' })).not.toThrow()
    expect(loadUsers).not.toHaveBeenCalled()
  })
})
