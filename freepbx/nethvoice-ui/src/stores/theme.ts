//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { useLoginStore } from './login'
import { getPreference, savePreference } from '@nethesis/vue-components'
import { useStorage } from '@vueuse/core'

export type Theme = 'light' | 'dark' | 'system'

const DARK_QUERY = '(prefers-color-scheme: dark)'

const getDarkQuery = () =>
  typeof window.matchMedia === 'function' ? window.matchMedia(DARK_QUERY) : null

export const isTheme = (value: unknown): value is Theme =>
  value === 'light' || value === 'dark' || value === 'system'

export const useThemeStore = defineStore('theme', () => {
  const loginStore = useLoginStore()
  const theme = ref<Theme>('system')
  const darkQuery = getDarkQuery()
  const systemDark = ref(darkQuery?.matches ?? false)

  darkQuery?.addEventListener?.('change', (event) => {
    systemDark.value = event.matches
  })

  const isLight = computed(() => {
    switch (theme.value) {
      case 'light':
        return true
      case 'dark':
        return false
      default:
        return !systemDark.value
    }
  })

  function setTheme(newTheme: Theme) {
    theme.value = newTheme

    const username = loginStore.username

    if (username) {
      savePreference('theme', newTheme, username)
    }

    systemDark.value = getDarkQuery()?.matches ?? false
    applyTheme()
  }

  function applyTheme() {
    if (isLight.value) {
      removeDarkClassFromDocument()
    } else {
      addDarkClassToDocument()
    }
  }

  function toggleTheme() {
    switch (theme.value) {
      case 'light':
        setTheme('dark')
        break
      case 'dark':
        setTheme('light')
        break
      default:
        setTheme(systemDark.value ? 'light' : 'dark')
    }
  }

  const addDarkClassToDocument = () => {
    document.documentElement.classList.add('dark')
  }

  const removeDarkClassFromDocument = () => {
    document.documentElement.classList.remove('dark')
  }

  function loadTheme() {
    const lastUser = useStorage('lastUser', '')
    let theme: unknown = null
    const userLogged = loginStore.username

    if (userLogged) {
      theme = getPreference('theme', userLogged)
    } else if (lastUser.value) {
      theme = getPreference('theme', lastUser.value)
    }
    setTheme(isTheme(theme) ? theme : 'system')
  }

  watch(systemDark, () => {
    if (theme.value === 'system') {
      applyTheme()
    }
  })

  watch(
    () => loginStore.username,
    (username) => {
      if (username) {
        loadTheme()
      }
    },
    { immediate: true },
  )

  return { theme, isLight, setTheme, toggleTheme, loadTheme }
})
