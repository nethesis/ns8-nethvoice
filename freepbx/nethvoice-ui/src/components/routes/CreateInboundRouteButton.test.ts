//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import { mount } from '@vue/test-utils'
import i18n, { loadLocaleMessages } from '@/i18n'
import { canWrite, type Permission, type Section } from '@/lib/permissions/permissions'
import CreateInboundRouteButton from './CreateInboundRouteButton.vue'

const permissions = ref<Permission[]>([])
const readOnly = ref<Section[]>([])
const push = vi.fn()

vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

vi.mock('@/queries/permissions/me', () => ({
  usePermissions: () => ({
    permissions,
    readOnly,
    isSuperadmin: computed(() => permissions.value.includes('superadmin')),
    canWrite: (section: Section) => canWrite(permissions.value, readOnly.value, section),
  }),
}))

const render = () => mount(CreateInboundRouteButton, { global: { plugins: [i18n] } })

describe('CreateInboundRouteButton', () => {
  beforeAll(async () => {
    await loadLocaleMessages('en')
  })

  beforeEach(() => {
    push.mockReset()
  })

  it('is offered to an administrator who can write the routes section', async () => {
    permissions.value = ['routes']
    readOnly.value = []
    const button = render().find('button')

    expect(button.exists()).toBe(true)
    await button.trigger('click')
    expect(push).toHaveBeenCalledOnce()
  })

  it('is offered to the superadmin', () => {
    permissions.value = ['superadmin']
    readOnly.value = []

    expect(render().find('button').exists()).toBe(true)
  })

  it('is hidden from a read-only routes administrator', () => {
    permissions.value = ['routes']
    readOnly.value = ['routes']

    expect(render().find('button').exists()).toBe(false)
  })

  it('is hidden from an administrator without the routes section', () => {
    permissions.value = ['trunks']
    readOnly.value = []

    expect(render().find('button').exists()).toBe(false)
  })
})
