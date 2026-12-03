//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { NeCombobox } from '@nethesis/vue-components'
import i18n from '@/i18n'
import { api } from '@/lib/api/client'
import { CREDENTIALS_STORAGE_KEY } from '@/lib/config'
import { useNotificationsStore } from '@/stores/notifications'
import SettingsView from './SettingsView.vue'

vi.mock('@/lib/api/v2', () => ({ apiV2: {}, unwrap: vi.fn() }))

vi.mock('@/lib/api/client', () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), DELETE: vi.fn(), use: vi.fn() },
  configureApiClient: vi.fn(),
}))

const LANGUAGES = { it: { default: false }, en: { default: true } }

let wrapper: VueWrapper | undefined
let pinia: Pinia
let routes: unknown[]

beforeEach(() => {
  localStorage.setItem(CREDENTIALS_STORAGE_KEY, JSON.stringify({ user: 'boss', hash: 'h' }))
  routes = [{ route_id: 1, name: 'national_it', trunks: [] }]
  vi.mocked(api.GET).mockImplementation(((path: string) =>
    Promise.resolve({
      data: path === '/settings/languages' ? LANGUAGES : routes,
    })) as unknown as typeof api.GET)
  vi.mocked(api.POST).mockResolvedValue({ data: undefined } as never)
  pinia = createPinia()
  setActivePinia(pinia)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  localStorage.clear()
  vi.clearAllMocks()
})

const mountView = async () => {
  wrapper = mount(SettingsView, { global: { plugins: [pinia, PiniaColada, i18n] } })
  await flushPromises()
  return wrapper
}

const saveButton = (view: VueWrapper) =>
  view.findAll('button').find((button) => button.text() === 'Save')!

describe('SettingsView', () => {
  it('shows the PBX language and the PBX country, each with its title', async () => {
    const view = await mountView()

    expect(view.find('h1').text()).toBe('Settings')
    expect(view.findAll('h2').map((heading) => heading.text())).toEqual([
      'PBX language',
      'PBX country',
    ])
  })

  it('shows the country of the outbound routes without letting it change', async () => {
    const view = await mountView()
    const country = view.find('[data-testid="pbx-country"]')

    expect(country.text()).toContain('Italy')
    expect(country.find('input').exists()).toBe(false)
    expect(view.findAllComponents(NeCombobox)).toHaveLength(1)
  })

  it('says the country is not set when there are no default outbound routes', async () => {
    routes = [{ route_id: 4, name: 'custom', trunks: [] }]
    const view = await mountView()

    expect(view.find('[data-testid="pbx-country"]').text()).toContain('Not set')
  })

  it('saves only a different language and reports it with a toast', async () => {
    const view = await mountView()
    const combobox = view.findComponent(NeCombobox)

    expect(combobox.props('modelValue')).toBe('en')
    expect(saveButton(view).attributes('disabled')).toBeDefined()

    combobox.vm.$emit('update:modelValue', 'it')
    await flushPromises()
    expect(saveButton(view).attributes('disabled')).toBeUndefined()

    await view.find('form').trigger('submit')
    await flushPromises()

    expect(api.POST).toHaveBeenCalledWith('/settings/defaultlanguage', { body: { lang: 'it' } })
    expect(useNotificationsStore().notifications[0]).toMatchObject({
      kind: 'success',
      title: 'PBX language saved',
    })
  })
})
