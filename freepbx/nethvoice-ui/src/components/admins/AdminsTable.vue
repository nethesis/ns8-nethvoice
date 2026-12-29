<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faArrowRotateLeft,
  faBan,
  faCircleCheck,
  faCircleInfo,
  faCircleQuestion,
  faCircleXmark,
  faLock,
  faPenToSquare,
  faTriangleExclamation,
  type IconDefinition,
} from '@fortawesome/free-solid-svg-icons'
import {
  NeBadgeV2,
  NeButton,
  NeDropdown,
  NeTable,
  NeTableBody,
  NeTableCell,
  NeTableHead,
  NeTableHeadCell,
  NeTableRow,
  NeTooltip,
  type NeBadgeV2Kind,
  type NeDropdownItem,
  type SortEvent,
} from '@nethesis/vue-components'
import {
  ACCESS_LEVEL_LABELS,
  canResetTwoFactor,
  getAccessLevel,
  getAdminSections,
  getTwoFactorStatus,
  isFullAccess,
  type AccessLevel,
  type AdminAccount,
  type TwoFactorStatus,
} from '@/lib/admins/admins'
import EnabledStatus from '@/components/common/EnabledStatus.vue'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'

const {
  admins,
  loading = false,
  currentUsername = '',
  sortKey = undefined,
  sortDescending = false,
} = defineProps<{
  admins: AdminAccount[]
  loading?: boolean
  currentUsername?: string
  sortKey?: string
  sortDescending?: boolean
}>()

const emit = defineEmits<{
  edit: [admin: AdminAccount]
  remove: [admin: AdminAccount]
  resetTwoFactor: [admin: AdminAccount]
  sort: [event: SortEvent]
}>()

const { t } = useI18n()
const runtimeConfigStore = useRuntimeConfigStore()

const LEVEL_BADGES: Record<AccessLevel, NeBadgeV2Kind> = {
  superadmin: 'rose',
  administrator: 'custom',
  limited: 'blue',
  read_only: 'gray',
}

const ORANGE_BADGE = 'bg-orange-100 text-orange-800 dark:bg-orange-700 dark:text-orange-100'

const TWO_FACTOR_ICONS: Record<TwoFactorStatus, { icon: IconDefinition; color: string }> = {
  configured: { icon: faCircleCheck, color: 'text-icon-enabled' },
  not_configured: { icon: faTriangleExclamation, color: 'text-icon-warning' },
  disabled: { icon: faCircleXmark, color: 'text-icon-neutral' },
  unknown: { icon: faCircleQuestion, color: 'text-icon-neutral' },
}

const brand = () => runtimeConfigStore.config.brandName

const administratorReason = () => t('admin_control.administrator_not_editable', { brand: brand() })

const levelLabel = (level: AccessLevel) => t(ACCESS_LEVEL_LABELS[level], { brand: brand() })

const levelDescription = (level: AccessLevel) => t(`admin_control.level_${level}_description`)

const describeSections = (admin: AdminAccount) => {
  if (admin.administrator) {
    return t('admin_control.all_sections')
  }
  if (isFullAccess(admin.permissions)) {
    return t('admin_control.all_sections_except_access_control')
  }
  return getAdminSections(admin.permissions)
    .map((section) => t(`${section}.title`))
    .join(', ')
}

const twoFactorLabel = (status: TwoFactorStatus) => {
  switch (status) {
    case 'configured':
      return t('admin_control.two_factor_configured')
    case 'not_configured':
      return t('admin_control.two_factor_not_configured')
    case 'disabled':
      return t('common.disabled')
    case 'unknown':
      return t('admin_control.two_factor_unknown')
  }
}

const isCurrentUser = (admin: AdminAccount) =>
  currentUsername !== '' && admin.username.toLowerCase() === currentUsername.toLowerCase()

const rows = computed(() =>
  admins.map((admin) => {
    const level = getAccessLevel(admin)
    const twoFactor = getTwoFactorStatus(admin)

    return {
      admin,
      level,
      twoFactor,
      twoFactorIcon: TWO_FACTOR_ICONS[twoFactor],
      sections: describeSections(admin),
      me: isCurrentUser(admin),
    }
  }),
)

const openFromMenu = (open: () => void) => {
  const buttonId = document.activeElement?.closest('[role="menu"]')?.getAttribute('aria-labelledby')
  const button = buttonId ? document.getElementById(buttonId) : null

  setTimeout(() => {
    button?.focus()
    open()
  })
}

const menuItems = (admin: AdminAccount): NeDropdownItem[] => [
  ...(canResetTwoFactor(admin)
    ? [
        {
          id: 'resetTwoFactor',
          label: t('admin_control.reset_two_factor'),
          icon: faArrowRotateLeft,
          action: () => openFromMenu(() => emit('resetTwoFactor', admin)),
        },
      ]
    : []),
  ...(canResetTwoFactor(admin) && admin.removable ? [{ id: 'divider' }] : []),
  ...(admin.removable
    ? [
        {
          id: 'remove',
          label: t('admin_control.remove_admin'),
          icon: faBan,
          danger: true,
          action: () => openFromMenu(() => emit('remove', admin)),
        },
      ]
    : []),
]
</script>

<template>
  <NeTable
    :aria-label="t('admin_control.administrators')"
    card-breakpoint="xl"
    :loading="loading"
    :skeleton-columns="5"
    :skeleton-rows="4"
    :sort-key="sortKey"
    :sort-descending="sortDescending"
  >
    <NeTableHead>
      <NeTableHeadCell sortable column-key="name" @sort="emit('sort', $event)">
        {{ t('common.name') }}
      </NeTableHeadCell>
      <NeTableHeadCell sortable column-key="access" @sort="emit('sort', $event)">
        {{ t('admin_control.access') }}
      </NeTableHeadCell>
      <NeTableHeadCell>{{ t('admin_control.sections') }}</NeTableHeadCell>
      <NeTableHeadCell>{{ t('admin_control.two_factor_status') }}</NeTableHeadCell>
      <NeTableHeadCell>
        <span class="sr-only">{{ t('common.actions') }}</span>
      </NeTableHeadCell>
    </NeTableHead>
    <NeTableBody>
      <NeTableRow
        v-for="{ admin, level, twoFactor, twoFactorIcon, sections, me } in rows"
        :key="admin.username"
        :data-testid="`admin-${admin.username}`"
      >
        <NeTableCell :data-label="t('common.name')">
          <div class="flex max-w-xs min-w-0 flex-col items-start">
            <span
              :class="[
                'wrap-break-word',
                admin.locked === true || admin.exists === false
                  ? 'text-tertiary-neutral'
                  : 'text-primary-neutral',
              ]"
            >
              {{ admin.displayName || admin.username }}
              <NeTooltip
                v-if="admin.exists === false"
                trigger-event="mouseenter focus"
                placement="top"
                class="inline-flex align-middle"
              >
                <template #trigger>
                  <button
                    type="button"
                    class="inline-flex align-middle"
                    :aria-label="t('admin_control.user_missing')"
                    :data-testid="`admin-missing-${admin.username}`"
                  >
                    <FontAwesomeIcon
                      :icon="faCircleInfo"
                      class="size-4 text-indigo-800 dark:text-indigo-300"
                      aria-hidden="true"
                    />
                  </button>
                </template>
                <template #content>{{ t('admin_control.user_missing') }}</template>
              </NeTooltip>
              <span
                v-if="me"
                class="text-tertiary-neutral whitespace-nowrap"
                :data-testid="`admin-me-${admin.username}`"
              >
                {{ t('admin_control.me') }}
              </span>
            </span>
            <span v-if="admin.displayName" class="text-secondary-neutral text-sm wrap-break-word">
              {{ admin.username }}
            </span>
            <EnabledStatus
              v-if="admin.exists !== false && admin.locked === true"
              :enabled="false"
              class="mt-1"
              :data-testid="`admin-disabled-${admin.username}`"
            />
          </div>
        </NeTableCell>
        <NeTableCell :data-label="t('admin_control.access')">
          <NeTooltip trigger-event="mouseenter focus" placement="top">
            <template #trigger>
              <span
                tabindex="0"
                class="focus-visible:ring-primary-500 dark:focus-visible:ring-primary-300 inline-flex rounded-md focus-visible:ring-2 focus-visible:outline-hidden"
                :data-testid="`admin-access-${admin.username}`"
              >
                <NeBadgeV2
                  :kind="LEVEL_BADGES[level]"
                  :custom-kind-classes="LEVEL_BADGES[level] === 'custom' ? ORANGE_BADGE : undefined"
                  size="xs"
                >
                  {{ levelLabel(level) }}
                </NeBadgeV2>
                <span class="sr-only">{{ levelDescription(level) }}</span>
              </span>
            </template>
            <template #content>{{ levelDescription(level) }}</template>
          </NeTooltip>
        </NeTableCell>
        <NeTableCell :data-label="t('admin_control.sections')">
          <span
            class="text-primary-neutral block max-w-40"
            :data-testid="`admin-sections-${admin.username}`"
          >
            {{ sections }}
          </span>
        </NeTableCell>
        <NeTableCell :data-label="t('admin_control.two_factor_status')">
          <div
            class="flex flex-wrap items-center gap-x-2 gap-y-1"
            :data-testid="`admin-two-factor-${admin.username}`"
          >
            <span class="flex items-center gap-2">
              <FontAwesomeIcon
                :icon="twoFactorIcon.icon"
                :class="['size-4 shrink-0', twoFactorIcon.color]"
                aria-hidden="true"
              />
              <span class="text-primary-neutral">{{ twoFactorLabel(twoFactor) }}</span>
            </span>
            <NeBadgeV2
              v-if="admin.twoFactorRequired && twoFactor === 'configured'"
              kind="gray"
              size="xs"
              :data-testid="`admin-two-factor-required-${admin.username}`"
            >
              {{ t('admin_control.two_factor_mandatory') }}
            </NeBadgeV2>
          </div>
        </NeTableCell>
        <NeTableCell :data-label="t('common.actions')">
          <div class="-ml-2.5 flex items-center gap-2 xl:ml-0 xl:justify-end">
            <NeButton v-if="admin.editable" kind="tertiary" @click="emit('edit', admin)">
              <template #prefix>
                <FontAwesomeIcon :icon="faPenToSquare" class="size-4" aria-hidden="true" />
              </template>
              {{ t('common.edit') }}
              <span class="sr-only">{{ admin.username }}</span>
            </NeButton>
            <NeTooltip v-else-if="admin.administrator" trigger-event="mouseenter focus">
              <template #trigger>
                <span
                  tabindex="0"
                  class="text-secondary-neutral focus-visible:ring-primary-500 dark:focus-visible:ring-primary-300 ml-2.5 flex items-center gap-2 rounded-xs whitespace-nowrap focus-visible:ring-2 focus-visible:outline-hidden xl:ml-0"
                  :data-testid="`admin-read-only-${admin.username}`"
                >
                  <FontAwesomeIcon :icon="faLock" class="size-4" aria-hidden="true" />
                  {{ t('admin_control.not_editable') }}
                  <span class="sr-only">{{ administratorReason() }}</span>
                </span>
              </template>
              <template #content>{{ administratorReason() }}</template>
            </NeTooltip>
            <div class="flex w-10 shrink-0 justify-end">
              <NeDropdown
                v-if="menuItems(admin).length > 0"
                :items="menuItems(admin)"
                :align-to-right="true"
                :open-menu-aria-label="t('admin_control.admin_actions', { name: admin.username })"
              />
            </div>
          </div>
        </NeTableCell>
      </NeTableRow>
    </NeTableBody>
  </NeTable>
</template>
