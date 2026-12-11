<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faArrowRotateLeft,
  faCircleCheck,
  faCircleMinus,
  faCirclePlus,
  faCircleXmark,
  faLock,
  faPenToSquare,
  faShieldHalved,
} from '@fortawesome/free-solid-svg-icons'
import {
  NeBadgeV2,
  NeButton,
  NeDropdown,
  NeEmptyState,
  NeTable,
  NeTableBody,
  NeTableCell,
  NeTableHead,
  NeTableHeadCell,
  NeTableRow,
  NeTooltip,
  type NeDropdownItem,
} from '@nethesis/vue-components'
import {
  canResetTwoFactor,
  getAdminSections,
  isFullAccess,
  type AdminAccount,
} from '@/lib/admins/admins'
import EnabledStatus from '@/components/common/EnabledStatus.vue'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'

const { admins, loading = false } = defineProps<{
  admins: AdminAccount[]
  loading?: boolean
}>()

const emit = defineEmits<{
  add: []
  edit: [admin: AdminAccount]
  remove: [admin: AdminAccount]
  resetTwoFactor: [admin: AdminAccount]
}>()

const { t } = useI18n()
const runtimeConfigStore = useRuntimeConfigStore()

const administratorReason = () =>
  t('admin_control.administrator_not_editable', { brand: runtimeConfigStore.config.brandName })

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
          label: t('admin_control.revoke'),
          icon: faCircleMinus,
          danger: true,
          action: () => openFromMenu(() => emit('remove', admin)),
        },
      ]
    : []),
]
</script>

<template>
  <NeEmptyState
    v-if="!loading && admins.length === 0"
    :title="t('admin_control.no_admins')"
    :icon="faShieldHalved"
    class="bg-elevation-2"
  >
    <NeButton kind="primary" size="lg" @click="emit('add')">
      <template #prefix>
        <FontAwesomeIcon :icon="faCirclePlus" class="size-4" aria-hidden="true" />
      </template>
      {{ t('admin_control.add_admin') }}
    </NeButton>
  </NeEmptyState>
  <NeTable
    v-else
    :aria-label="t('admin_control.administrators')"
    card-breakpoint="xl"
    :loading="loading"
    :skeleton-columns="4"
    :skeleton-rows="4"
  >
    <NeTableHead>
      <NeTableHeadCell>{{ t('common.name') }}</NeTableHeadCell>
      <NeTableHeadCell>{{ t('admin_control.access') }}</NeTableHeadCell>
      <NeTableHeadCell>{{ t('admin_control.two_factor') }}</NeTableHeadCell>
      <NeTableHeadCell>
        <span class="sr-only">{{ t('common.actions') }}</span>
      </NeTableHeadCell>
    </NeTableHead>
    <NeTableBody>
      <NeTableRow
        v-for="admin in admins"
        :key="admin.username"
        :data-testid="`admin-${admin.username}`"
      >
        <NeTableCell :data-label="t('common.name')">
          <div class="flex max-w-xs min-w-0 flex-col">
            <span class="flex min-w-0 flex-wrap items-center gap-2">
              <span
                :class="[
                  'wrap-break-word',
                  admin.locked === true || admin.exists === false
                    ? 'text-tertiary-neutral'
                    : 'text-primary-neutral',
                ]"
              >
                {{ admin.displayName || admin.username }}
              </span>
              <NeBadgeV2
                v-if="admin.exists === false"
                kind="rose"
                size="xs"
                class="shrink-0"
                :data-testid="`admin-missing-${admin.username}`"
              >
                {{ t('admin_control.user_missing') }}
              </NeBadgeV2>
              <EnabledStatus
                v-else-if="admin.locked === true"
                :enabled="false"
                class="shrink-0"
                :data-testid="`admin-disabled-${admin.username}`"
              />
            </span>
            <span v-if="admin.displayName" class="text-secondary-neutral text-sm wrap-break-word">
              {{ admin.username }}
            </span>
          </div>
        </NeTableCell>
        <NeTableCell :data-label="t('admin_control.access')">
          <div class="flex flex-wrap gap-1">
            <NeBadgeV2 v-if="admin.administrator" kind="indigo" size="xs">
              {{ t('admin_control.superadmin', { brand: runtimeConfigStore.config.brandName }) }}
            </NeBadgeV2>
            <NeBadgeV2 v-else-if="isFullAccess(admin.permissions)" kind="indigo" size="xs">
              {{ t('admin_control.full_access') }}
            </NeBadgeV2>
            <NeBadgeV2
              v-for="section in getAdminSections(admin.permissions)"
              v-else
              :key="section"
              kind="blue"
              size="xs"
            >
              {{ t(`${section}.title`) }}
            </NeBadgeV2>
            <NeBadgeV2
              v-if="admin.readOnly"
              kind="amber"
              size="xs"
              :data-testid="`admin-read-only-badge-${admin.username}`"
            >
              {{ t('admin_control.read_only_badge') }}
            </NeBadgeV2>
          </div>
        </NeTableCell>
        <NeTableCell :data-label="t('admin_control.two_factor')">
          <div class="flex flex-col gap-1" :data-testid="`admin-two-factor-${admin.username}`">
            <span v-if="admin.twoFactorEnabled !== null" class="flex items-center gap-2">
              <FontAwesomeIcon
                :icon="admin.twoFactorEnabled ? faCircleCheck : faCircleXmark"
                :class="[
                  'size-4 shrink-0',
                  admin.twoFactorEnabled ? 'text-icon-enabled' : 'text-icon-neutral',
                ]"
                aria-hidden="true"
              />
              {{
                admin.twoFactorEnabled
                  ? t('common.enabled')
                  : t('admin_control.two_factor_not_enabled')
              }}
            </span>
            <span v-else class="text-tertiary-neutral">
              {{ t('admin_control.two_factor_unknown') }}
            </span>
            <NeBadgeV2
              v-if="admin.twoFactorRequired"
              kind="gray"
              size="xs"
              class="self-start"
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
                  class="text-secondary-neutral focus-visible:ring-primary-500 dark:focus-visible:ring-primary-300 ml-2.5 flex items-center gap-2 rounded-xs focus-visible:ring-2 focus-visible:outline-hidden xl:ml-0"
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
