<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { isPhoneIslandTeardownError, PHONE_ISLAND_EVENT_NAMES } from '@/lib/adminPhone/adminPhone'
import type { PhoneIslandInstance } from '@/lib/adminPhone/phoneIslandRuntime'
import { useAdminPhoneStore } from '@/stores/adminPhone'
import { useThemeStore } from '@/stores/theme'
import { useAfterFirstView } from '@/composables/useAfterFirstView'

const adminPhoneStore = useAdminPhoneStore()
const container = useTemplateRef<HTMLDivElement>('container')
const themeStore = useThemeStore()
const afterFirstView = useAfterFirstView()
let firstViewShown: Promise<void> | null = null

const PHONE_ISLAND_THEME_KEY = 'phone-island-theme-selected'

const islandTheme = () => (themeStore.isLight ? 'light' : 'dark')

const storeIslandTheme = () => {
  try {
    localStorage.setItem(PHONE_ISLAND_THEME_KEY, JSON.stringify({ themeSelected: islandTheme() }))
  } catch {
    return
  }
}

watch(
  () => themeStore.isLight,
  () => {
    storeIslandTheme()
    window.dispatchEvent(
      new CustomEvent('phone-island-theme-change', { detail: { selectedTheme: islandTheme() } }),
    )
  },
)

let instance: PhoneIslandInstance | null = null
let mountRequest = 0

const unmountIsland = () => {
  mountRequest += 1
  instance?.unmount()
  instance = null
}

const waitForFirstViewOrCall = async () => {
  firstViewShown ??= afterFirstView()
  let stop = () => {}
  const callRequested = new Promise<void>((resolve) => {
    stop = watch(
      () => adminPhoneStore.pendingNumber !== '',
      (requested) => {
        if (requested) {
          resolve()
        }
      },
      { immediate: true },
    )
  })

  try {
    await Promise.race([firstViewShown, callRequested])
  } finally {
    stop()
  }
}

const mountIsland = async (dataConfig: string, displayName: string) => {
  const request = mountRequest

  try {
    await waitForFirstViewOrCall()
    const { mountPhoneIsland } = await import('@/lib/adminPhone/phoneIslandRuntime')

    if (request !== mountRequest || !container.value) {
      return
    }
    storeIslandTheme()
    instance = mountPhoneIsland(container.value, { dataConfig, displayName })
  } catch (error) {
    if (request === mountRequest) {
      adminPhoneStore.fail(error)
    }
  }
}

watch(
  [() => adminPhoneStore.dataConfig, () => adminPhoneStore.islandGeneration, container],
  ([dataConfig, , element]) => {
    unmountIsland()

    if (dataConfig && element) {
      void mountIsland(dataConfig, adminPhoneStore.displayName)
    }
  },
  { immediate: true },
)

for (const name of PHONE_ISLAND_EVENT_NAMES) {
  useEventListener(window, name, (event: Event) => {
    adminPhoneStore.handleIslandEvent(name, event instanceof CustomEvent ? event.detail : null)
  })
}

useEventListener(window, 'error', (event: ErrorEvent) => {
  if (isPhoneIslandTeardownError(event.error)) {
    event.preventDefault()
  }
})

useEventListener(window, 'unhandledrejection', (event: PromiseRejectionEvent) => {
  if (isPhoneIslandTeardownError(event.reason)) {
    event.preventDefault()
  }
})

onMounted(() => {
  adminPhoneStore.start()
})

onBeforeUnmount(() => {
  unmountIsland()
  adminPhoneStore.stop()
})
</script>

<template>
  <Teleport to="body">
    <div
      ref="container"
      :class="[
        'pointer-events-none fixed inset-0 z-110',
        { invisible: !adminPhoneStore.isIslandVisible },
      ]"
      :aria-hidden="adminPhoneStore.isIslandVisible ? undefined : 'true'"
      data-testid="phone-island-host"
    />
  </Teleport>
</template>
