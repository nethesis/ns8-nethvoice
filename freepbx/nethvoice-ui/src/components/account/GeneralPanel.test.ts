//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import i18n from '@/i18n'
import { useThemeStore } from '@/stores/theme'
import GeneralPanel from './GeneralPanel.vue'

let wrapper: VueWrapper | undefined
let pinia: Pinia

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined }))
  pinia = createPinia()
  setActivePinia(pinia)
  document.documentElement.classList.remove('dark')
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.unstubAllGlobals()
})

const mountPanel = () => {
  wrapper = mount(GeneralPanel, {
    global: {
      plugins: [pinia, PiniaColada, i18n],
      stubs: {
        ProfilePanel: true,
        ChangePasswordDrawer: true,
        EnableTwoFactorDrawer: true,
        DisableTwoFactorModal: true,
      },
    },
  })
  return wrapper
}

const themeRadio = (panel: VueWrapper, theme: string) =>
  panel.find<HTMLInputElement>(`[data-testid="theme-picker"] input[value="${theme}"]`)

describe('GeneralPanel', () => {
  it('shows the sections of the account in order, each with its title', () => {
    const panel = mountPanel()

    expect(panel.findAll('h2').map((heading) => heading.text())).toEqual([
      'User interface language',
      'User interface theme',
      'Profile',
      'Change password',
      'Two-factor authentication',
    ])
  })

  it('offers light, dark and system themes and applies the one chosen', async () => {
    const panel = mountPanel()
    const themeStore = useThemeStore()
    themeStore.setTheme('system')
    await flushPromises()

    const labels = panel
      .findAll('[data-testid="theme-picker"] fieldset label')
      .map((label) => label.text())
    expect(labels).toEqual(['Light', 'Dark', 'System'])
    expect(themeRadio(panel, 'system').element.checked).toBe(true)

    await themeRadio(panel, 'dark').setValue(true)
    expect(themeStore.theme).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)

    themeStore.toggleTheme()
    await flushPromises()
    expect(themeRadio(panel, 'light').element.checked).toBe(true)
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })
})
