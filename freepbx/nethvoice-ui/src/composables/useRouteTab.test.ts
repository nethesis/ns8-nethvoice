//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { beforeEach, describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { CREDENTIALS_STORAGE_KEY } from '@/lib/config'
import { readViewState, writeViewState } from './useViewState'
import { useRouteTab } from './useRouteTab'

const TAB_NAMES = ['overview', 'users', 'groups'] as const

const setup = async (path: string, persistId?: string) => {
  const Section = defineComponent({
    setup() {
      const { selectedTab } = useRouteTab(TAB_NAMES, persistId)
      return () =>
        h('div', [
          h('span', { 'data-testid': 'tab' }, selectedTab.value),
          h('button', { onClick: () => (selectedTab.value = 'users') }, 'users'),
          h('button', { onClick: () => (selectedTab.value = 'overview') }, 'overview'),
        ])
    },
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/users/:tab(overview|users|groups)?', name: 'users', component: Section },
      { path: '/other', name: 'other', component: { render: () => h('p') } },
    ],
  })
  await router.push(path)
  const wrapper = mount(
    { render: () => h(RouterView) },
    {
      global: { plugins: [router, createPinia(), PiniaColada] },
    },
  )
  await flushPromises()
  return { router, wrapper }
}

describe('useRouteTab', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem(CREDENTIALS_STORAGE_KEY, JSON.stringify({ user: 'admin', hash: 'x' }))
  })

  it('should open the last tab of the user when the section has no tab', async () => {
    writeViewState('usersTabs', 'admin', { tab: 'groups' })

    const { router, wrapper } = await setup('/users', 'usersTabs')

    expect(router.currentRoute.value.fullPath).toBe('/users/groups')
    expect(wrapper.get('[data-testid="tab"]').text()).toBe('groups')
  })

  it('should keep the tab in the address over the saved one', async () => {
    writeViewState('usersTabs', 'admin', { tab: 'groups' })

    const { router } = await setup('/users/users', 'usersTabs')

    expect(router.currentRoute.value.fullPath).toBe('/users/users')
    expect(readViewState('usersTabs', 'admin')).toEqual({ tab: 'users' })
  })

  it('should save the selected tab and forget it on the first tab', async () => {
    const { wrapper } = await setup('/users', 'usersTabs')

    await wrapper.findAll('button')[0]!.trigger('click')
    await flushPromises()
    expect(readViewState('usersTabs', 'admin')).toEqual({ tab: 'users' })

    await wrapper.findAll('button')[1]!.trigger('click')
    await flushPromises()
    expect(readViewState('usersTabs', 'admin')).toEqual({})
  })

  it('should write the shown tab in the address without a new history entry', async () => {
    const { router, wrapper } = await setup('/other')
    await router.push('/users')
    await flushPromises()

    await wrapper.findAll('button')[1]!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/users/overview')

    router.back()
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/other')
  })

  it('should ignore a saved tab that no longer exists', async () => {
    writeViewState('usersTabs', 'admin', { tab: 'removed' })

    const { router, wrapper } = await setup('/users', 'usersTabs')

    expect(router.currentRoute.value.fullPath).toBe('/users')
    expect(wrapper.get('[data-testid="tab"]').text()).toBe('overview')
  })

  it('should not restore the tab without a persistence id', async () => {
    writeViewState('usersTabs', 'admin', { tab: 'groups' })

    const { router } = await setup('/users')

    expect(router.currentRoute.value.fullPath).toBe('/users')
  })
})
