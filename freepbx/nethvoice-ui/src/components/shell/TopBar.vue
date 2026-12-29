<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { NeButton, NeDropdown, NeTooltip } from '@nethesis/vue-components'
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useThemeStore } from '@/stores/theme'
import { useDensityStore } from '@/stores/density'
import { useLoginStore } from '@/stores/login'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import {
  faArrowRightFromBracket,
  faArrowUpRightFromSquare,
  faAward,
  faBars,
  faBell,
  faChevronDown,
  faCircleQuestion,
  faClockRotateLeft,
  faMoon,
  faSun,
  faTableCells,
  faTableCellsLarge,
  faCircleUser,
} from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { useI18n } from 'vue-i18n'
import { useNotificationsStore } from '@/stores/notifications'
import { FREEPBX_ADMIN_URL, LEGACY_WIZARD_URL } from '@/lib/config'
import { useDashboardSubscription } from '@/queries/dashboard/subscription'
import { usePermissions } from '@/queries/permissions/me'
import { useAccountRole } from '@/composables/useAccountRole'
import AccountAvatar from '@/components/account/AccountAvatar.vue'

const emit = defineEmits<{ openSidebar: [] }>()

const openSidebarRef = useTemplateRef<HTMLButtonElement>('openSidebarRef')

defineExpose({ focusOpenSidebar: () => openSidebarRef.value?.focus() })

const { t } = useI18n()
const router = useRouter()
const themeStore = useThemeStore()
const densityStore = useDensityStore()
const loginStore = useLoginStore()
const { state: subscriptionState } = useDashboardSubscription()
const isEnterprise = computed(() => subscriptionState.value.data?.plan === 'enterprise')
const runtimeConfigStore = useRuntimeConfigStore()
const notificationsStore = useNotificationsStore()
const { isSuperadmin, hasFreepbxAccess, permissions } = usePermissions()

const topBarButtonClasses =
  'flex rounded-full p-2.5 text-secondary-neutral hover:bg-elevation-2 hover:text-primary-neutral transition-colors duration-(--duration-small)'
const shakeNotificationsIcon = ref(false)

const roleLabel = useAccountRole()

watch(
  hasFreepbxAccess,
  (access) => {
    if (access) {
      loginStore.ensureFreepbxSession()
    }
  },
  { immediate: true },
)

const accountMenuOptions = computed(() => {
  const accountItems = [
    ...(permissions.value.length > 0
      ? [
          {
            id: 'account',
            label: t('account.title'),
            icon: faCircleUser,
            action: () => router.push({ name: 'account' }),
          },
        ]
      : []),
    ...(hasFreepbxAccess.value
      ? [
          {
            id: 'advancedSettings',
            label: t('shell.open_advanced_settings'),
            icon: faArrowUpRightFromSquare,
            action: () => window.open(FREEPBX_ADMIN_URL, '_blank', 'noopener'),
          },
        ]
      : []),
  ]
  return [
    ...accountItems,
    ...(accountItems.length > 0 ? [{ id: 'account-divider' }] : []),
    {
      id: 'switchDensity',
      label: densityStore.isCompact
        ? t('shell.switch_to_standard_view')
        : t('shell.switch_to_compact_view'),
      icon: densityStore.isCompact ? faTableCellsLarge : faTableCells,
      action: () => densityStore.toggleDensity(),
    },
    {
      id: 'switchTheme',
      label: themeStore.isLight
        ? t('shell.switch_to_dark_theme')
        : t('shell.switch_to_light_theme'),
      icon: themeStore.isLight ? faMoon : faSun,
      action: () => themeStore.toggleTheme(),
    },
    { id: 'divider' },
    {
      id: 'logout',
      label: t('shell.sign_out'),
      icon: faArrowRightFromBracket,
      action: signOut,
    },
  ]
})

function openPreviousInterface() {
  window.location.assign(LEGACY_WIZARD_URL)
}

watch(
  () => notificationsStore.numNotifications,
  (newNum, oldNum) => {
    if (newNum > oldNum) {
      setTimeout(() => {
        shakeNotificationsIcon.value = true
      }, 700)

      setTimeout(() => {
        shakeNotificationsIcon.value = false
      }, 2700)
    }
  },
)

async function signOut() {
  await loginStore.logout()
  router.push({ name: 'login' })
}

function openNotificationsDrawer() {
  notificationsStore.setNotificationDrawerOpen(true)
}
</script>

<template>
  <div
    class="sticky top-0 z-40 flex h-16 shrink-0 items-center gap-x-4 border-b border-gray-200 bg-white px-4 sm:gap-x-6 sm:px-6 lg:px-8 dark:border-gray-700 dark:bg-gray-950"
  >
    <NeTooltip trigger-event="mouseenter focus" placement="bottom" class="flex lg:hidden">
      <template #trigger>
        <button
          ref="openSidebarRef"
          type="button"
          class="text-tertiary-neutral hover:bg-elevation-2 hover:text-primary-neutral -mx-2.5 rounded-full p-2.5 transition-colors duration-(--duration-small)"
          @click="emit('openSidebar')"
        >
          <span class="sr-only">{{ $t('shell.open_sidebar') }}</span>
          <FontAwesomeIcon :icon="faBars" class="h-6 w-6 shrink-0" aria-hidden="true" />
        </button>
      </template>
      <template #content>{{ $t('shell.open_sidebar') }}</template>
    </NeTooltip>

    <div class="h-6 w-px bg-gray-200 lg:hidden dark:bg-gray-700" aria-hidden="true" />

    <div class="flex flex-1 gap-x-4 self-stretch lg:gap-x-6">
      <div class="relative flex flex-1 items-center"></div>
      <div class="flex items-center gap-x-4">
        <NeTooltip
          v-if="isSuperadmin"
          trigger-event="mouseenter focus"
          placement="bottom"
          class="flex md:hidden"
        >
          <template #trigger>
            <button
              type="button"
              :class="topBarButtonClasses"
              data-testid="topbar-previous-interface-icon"
              @click="openPreviousInterface"
            >
              <span class="sr-only">{{ $t('shell.switch_to_previous_interface') }}</span>
              <FontAwesomeIcon
                :icon="faClockRotateLeft"
                class="h-6 w-6 shrink-0"
                aria-hidden="true"
              />
            </button>
          </template>
          <template #content>{{ $t('shell.switch_to_previous_interface') }}</template>
        </NeTooltip>
        <NeButton
          v-if="isSuperadmin"
          kind="tertiary"
          size="sm"
          class="hidden shrink-0 md:inline-flex"
          data-testid="topbar-previous-interface"
          @click="openPreviousInterface"
        >
          <template #prefix>
            <FontAwesomeIcon :icon="faClockRotateLeft" class="h-4 w-4" aria-hidden="true" />
          </template>
          {{ $t('shell.switch_to_previous_interface') }}
        </NeButton>
        <NeTooltip
          v-if="isEnterprise"
          trigger-event="mouseenter focus"
          placement="bottom"
          class="hidden min-w-0 sm:flex"
        >
          <template #trigger>
            <p
              class="text-secondary-neutral flex min-w-0 items-center gap-2 text-sm"
              data-testid="topbar-subscription"
            >
              <FontAwesomeIcon :icon="faAward" class="size-4 shrink-0" aria-hidden="true" />
              <span class="sr-only">{{ $t('shell.enterprise_instance') }}:</span>
              <span class="truncate">{{ runtimeConfigStore.instanceLabel }}</span>
            </p>
          </template>
          <template #content>{{ $t('shell.enterprise_instance') }}</template>
        </NeTooltip>
        <div
          class="hidden lg:block lg:h-6 lg:w-px lg:bg-gray-200 dark:lg:bg-gray-700"
          aria-hidden="true"
        />

        <div class="-mr-2.5 flex items-center gap-x-1">
          <NeTooltip
            v-if="runtimeConfigStore.showDocs"
            trigger-event="mouseenter focus"
            placement="bottom"
            class="flex"
          >
            <template #trigger>
              <a
                :href="runtimeConfigStore.docsUrl"
                target="_blank"
                rel="noreferrer"
                :class="[topBarButtonClasses, 'items-center gap-3']"
              >
                <span class="sr-only">{{ $t('shell.help') }}</span>
                <FontAwesomeIcon
                  :icon="faCircleQuestion"
                  class="h-6 w-6 shrink-0"
                  aria-hidden="true"
                />
              </a>
            </template>
            <template #content>
              {{ $t('shell.help') }}
            </template>
          </NeTooltip>

          <NeTooltip trigger-event="mouseenter focus" placement="bottom" class="flex">
            <template #trigger>
              <button type="button" :class="topBarButtonClasses" @click="openNotificationsDrawer">
                <span class="sr-only">{{ $t('shell.show_notifications') }}</span>
                <FontAwesomeIcon
                  :icon="faBell"
                  :class="['h-6 w-6 shrink-0', { 'fa-shake': shakeNotificationsIcon }]"
                  aria-hidden="true"
                />
              </button>
            </template>
            <template #content>
              {{ $t('shell.show_notifications') }}
            </template>
          </NeTooltip>

          <NeTooltip trigger-event="mouseenter focus" placement="bottom" class="flex">
            <template #trigger>
              <NeDropdown
                :items="accountMenuOptions"
                :align-to-right="true"
                :open-menu-aria-label="$t('shell.open_account_menu')"
                menu-classes="z-150!"
                class="relative *:focus-visible:outline-hidden"
              >
                <template #button>
                  <span
                    :class="[
                      topBarButtonClasses,
                      'in-focus-visible:ring-primary-500 dark:in-focus-visible:ring-primary-300 in-focus-visible:ring-2',
                    ]"
                    data-testid="account-menu"
                    aria-hidden="true"
                  >
                    <span class="flex items-center gap-2">
                      <AccountAvatar size="sm" />
                      <FontAwesomeIcon
                        :icon="faChevronDown"
                        class="h-3 w-3 shrink-0"
                        aria-hidden="true"
                      />
                    </span>
                  </span>
                </template>
                <template #menuHeader>
                  <div class="space-y-1 px-4 py-2 text-sm">
                    <div class="flex flex-col gap-1">
                      <div class="text-primary-neutral font-medium">
                        {{ loginStore.username }}
                      </div>
                      <div
                        v-if="roleLabel"
                        class="text-tertiary-neutral mb-1"
                        data-testid="account-role"
                      >
                        {{ roleLabel }}
                      </div>
                    </div>
                  </div>
                  <hr class="my-1" />
                </template>
              </NeDropdown>
            </template>
            <template #content>
              {{ $t('shell.account') }}
            </template>
          </NeTooltip>
        </div>
      </div>
    </div>
  </div>
</template>
