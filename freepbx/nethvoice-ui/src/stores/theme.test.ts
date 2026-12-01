//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { isTheme, useThemeStore } from './theme'

let systemDark = false
let listeners: ((event: { matches: boolean }) => void)[] = []

const changeSystemTheme = (dark: boolean) => {
  systemDark = dark
  listeners.forEach((listener) => listener({ matches: dark }))
}

const isDark = () => document.documentElement.classList.contains('dark')

beforeEach(() => {
  systemDark = false
  listeners = []
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query === '(prefers-color-scheme: dark)' && systemDark
    },
    addEventListener: (_: string, listener: (event: { matches: boolean }) => void) =>
      listeners.push(listener),
  }))
  setActivePinia(createPinia())
  document.documentElement.classList.remove('dark')
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('theme store', () => {
  it('knows the themes it can apply', () => {
    expect(['light', 'dark', 'system'].every(isTheme)).toBe(true)
    expect(isTheme('auto')).toBe(false)
    expect(isTheme(null)).toBe(false)
  })

  it('follows the theme of the device while the system theme is chosen', async () => {
    const store = useThemeStore()
    store.setTheme('system')
    expect(isDark()).toBe(false)
    expect(store.isLight).toBe(true)

    changeSystemTheme(true)
    await nextTick()
    expect(isDark()).toBe(true)
    expect(store.isLight).toBe(false)

    changeSystemTheme(false)
    await nextTick()
    expect(isDark()).toBe(false)
  })

  it('keeps an explicit theme when the device changes', async () => {
    const store = useThemeStore()
    store.setTheme('light')

    changeSystemTheme(true)
    await nextTick()
    expect(isDark()).toBe(false)
    expect(store.theme).toBe('light')

    store.setTheme('dark')
    changeSystemTheme(false)
    await nextTick()
    expect(isDark()).toBe(true)
  })

  it('switches the system theme to the opposite explicit theme', () => {
    systemDark = true
    const store = useThemeStore()
    store.setTheme('system')

    store.toggleTheme()
    expect(store.theme).toBe('light')
    expect(isDark()).toBe(false)
    store.toggleTheme()
    expect(store.theme).toBe('dark')
    expect(isDark()).toBe(true)
  })
})
