<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useTitle } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { PiniaColadaDevtools } from '@pinia/colada-devtools'
import BrandLogo from '@/components/shell/BrandLogo.vue'
import AppShell from '@/components/shell/AppShell.vue'
import ToastNotificationsArea from '@/components/shell/ToastNotificationsArea.vue'
import SignInSplash from '@/components/shell/SignInSplash.vue'
import { useThemeStore } from '@/stores/theme'
import { useDensityStore } from '@/stores/density'
import { useLoginStore } from '@/stores/login'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import { describeError, useNotificationsStore } from '@/stores/notifications'
import { useWizardState } from '@/queries/setup/wizardState'
import { useMe } from '@/queries/permissions/me'
import { IS_E2E } from '@/lib/config'
import { isTwoFactorSetupError } from '@/lib/api/errors'
import {
  canAccess,
  getTwoFactorSetupRoute,
  TWO_FACTOR_SETUP_ROUTE,
} from '@/lib/permissions/permissions'
import { areSystemAlertsAllowed, useSystemAlerts } from '@/composables/useSystemAlerts'
import { loadUserLocale } from '@/i18n'

const themeStore = useThemeStore()
const densityStore = useDensityStore()
const runtimeConfigStore = useRuntimeConfigStore()
const route = useRoute()
const router = useRouter()
const loginStore = useLoginStore()
const notificationsStore = useNotificationsStore()
const { state: wizardState } = useWizardState()
const { state: meState } = useMe()
const { t, te } = useI18n()
const initialTitle = document.title

// A page whose requests the server refuses for a pending two-factor enrollment is not shown while
// the session moves to the setup page: its errors would describe the refusal.
const layout = computed(() =>
  route.matched.length > 0 && !loginStore.leavingForTwoFactorSetup
    ? (route.meta.layout ?? 'app')
    : null,
)

const pageTitle = computed(() => {
  if (!runtimeConfigStore.loaded) {
    return initialTitle
  }
  const brandName = runtimeConfigStore.failed ? initialTitle : runtimeConfigStore.config.brandName
  const titleKey = route.meta.titleKey

  if (!titleKey || !te(titleKey)) {
    return brandName
  }
  return `${t(titleKey, { brand: brandName })} - ${brandName}`
})

useTitle(pageTitle)

if (areSystemAlertsAllowed()) {
  useSystemAlerts(() => loginStore.isAuthenticated && layout.value === 'app')
}

watch(
  () => loginStore.isAuthenticated,
  (isAuthenticated) => {
    if (!isAuthenticated && !route.meta.public) {
      router.push({
        name: 'login',
        query: route.fullPath === '/' ? {} : { redirect: route.fullPath },
      })
    }
  },
)

watch(
  () => loginStore.twoFactorSetupRequests,
  () => {
    if (route.name !== TWO_FACTOR_SETUP_ROUTE && !route.meta.public) {
      router.replace(getTwoFactorSetupRoute(route))
    }
  },
)

watch(
  () => loginStore.username,
  (username) => {
    if (username) {
      loadUserLocale(username)
    }
  },
  { immediate: true },
)

watch(
  () => meState.value.data?.permissions,
  (permissions) => {
    const section = route.meta.section

    if (permissions && section && !canAccess(permissions, section)) {
      router.replace({ path: route.path, query: route.query, hash: route.hash, force: true })
    }
  },
)

watch(
  () => wizardState.value.status === 'error',
  (failed) => {
    if (failed && loginStore.isAuthenticated && !isTwoFactorSetupError(wizardState.value.error)) {
      notificationsStore.createNotification({
        kind: 'warning',
        title: t('setup.cannot_check_setup'),
        description: describeError(wizardState.value.error),
      })
    }
  },
)

onMounted(() => {
  themeStore.loadTheme()
  densityStore.loadDensity()
  runtimeConfigStore.load()
})
</script>

<template>
  <div class="h-full">
    <AppShell v-if="layout === 'app'" />
    <RouterView v-else-if="layout === 'blank'" />
    <div
      v-else-if="loginStore.isAuthenticated"
      role="status"
      :aria-label="t('common.loading')"
      data-testid="app-loading"
    >
      <!-- the static skeleton in index.html is a copy of this markup, which takes its place -->
      <div class="hidden lg:fixed lg:flex lg:h-screen lg:w-72 lg:flex-col">
        <div
          class="flex grow flex-col gap-y-5 border-r border-gray-200 bg-white px-2 pb-4 dark:border-gray-700 dark:bg-gray-950"
        >
          <div class="flex h-16 shrink-0 items-center">
            <BrandLogo v-if="runtimeConfigStore.loaded" class="h-7 w-auto px-3" />
            <div
              v-else
              class="mx-3 h-7 w-28 rounded bg-gray-300 motion-safe:animate-pulse dark:bg-gray-700"
            ></div>
          </div>
          <div class="flex flex-col gap-3 px-4 motion-safe:animate-pulse">
            <div class="h-5 w-7/8 rounded bg-gray-300 dark:bg-gray-700"></div>
            <div class="h-5 w-3/4 rounded bg-gray-300 dark:bg-gray-700"></div>
            <div class="h-5 w-11/12 rounded bg-gray-300 dark:bg-gray-700"></div>
            <div class="h-5 w-4/5 rounded bg-gray-300 dark:bg-gray-700"></div>
            <div class="h-5 w-2/3 rounded bg-gray-300 dark:bg-gray-700"></div>
            <div class="h-5 w-9/10 rounded bg-gray-300 dark:bg-gray-700"></div>
            <div class="h-5 w-3/4 rounded bg-gray-300 dark:bg-gray-700"></div>
          </div>
        </div>
      </div>
      <div class="lg:pl-72">
        <div
          class="h-16 border-b border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-950"
        ></div>
        <div class="flex flex-col gap-8 px-4 py-10 sm:px-6 lg:px-8">
          <div
            class="h-6 max-w-xs rounded bg-gray-300 motion-safe:animate-pulse dark:bg-gray-700"
          ></div>
          <div class="flex flex-col gap-3 motion-safe:animate-pulse">
            <div class="h-5 w-11/12 rounded bg-gray-300 dark:bg-gray-700"></div>
            <div class="h-5 w-2/3 rounded bg-gray-300 dark:bg-gray-700"></div>
            <div class="h-5 w-5/6 rounded bg-gray-300 dark:bg-gray-700"></div>
            <div class="h-5 w-full rounded bg-gray-300 dark:bg-gray-700"></div>
            <div class="h-5 w-3/4 rounded bg-gray-300 dark:bg-gray-700"></div>
            <div class="h-5 w-7/8 rounded bg-gray-300 dark:bg-gray-700"></div>
            <div class="h-5 w-2/3 rounded bg-gray-300 dark:bg-gray-700"></div>
            <div class="h-5 w-4/5 rounded bg-gray-300 dark:bg-gray-700"></div>
          </div>
        </div>
      </div>
    </div>
    <SignInSplash />
    <ToastNotificationsArea />
  </div>
  <PiniaColadaDevtools v-if="!IS_E2E" />
</template>
