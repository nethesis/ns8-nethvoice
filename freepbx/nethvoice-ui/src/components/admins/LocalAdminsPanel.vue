<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faRepeat, faTrash } from '@fortawesome/free-solid-svg-icons'
import {
  NeBadgeV2,
  NeButton,
  NeDropdown,
  NeInlineNotification,
  NeTable,
  NeTableBody,
  NeTableCell,
  NeTableHead,
  NeTableHeadCell,
  NeTableRow,
  type NeDropdownItem,
} from '@nethesis/vue-components'
import { getAdminSections, isFullAccess, type LocalAdmin } from '@/lib/admins/admins'

const { localAdmins, canConvert = true } = defineProps<{
  localAdmins: LocalAdmin[]
  canConvert?: boolean
}>()

const emit = defineEmits<{ convert: [admin: LocalAdmin]; remove: [admin: LocalAdmin] }>()

const { t } = useI18n()

const openFromMenu = (open: () => void) => {
  const buttonId = document.activeElement?.closest('[role="menu"]')?.getAttribute('aria-labelledby')
  const button = buttonId ? document.getElementById(buttonId) : null

  setTimeout(() => {
    button?.focus()
    open()
  })
}

const menuItems = (admin: LocalAdmin): NeDropdownItem[] => [
  {
    id: 'delete',
    label: t('common.delete'),
    icon: faTrash,
    danger: true,
    action: () => openFromMenu(() => emit('remove', admin)),
  },
]
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="local-admins">
    <NeInlineNotification
      kind="warning"
      :title="t('admin_control.local_admins_title')"
      :description="
        canConvert
          ? t('admin_control.local_admins_description')
          : t('admin_control.local_admins_description_read_only')
      "
    />
    <NeTable :aria-label="t('admin_control.local_admins')" card-breakpoint="xl">
      <NeTableHead>
        <NeTableHeadCell>{{ t('common.name') }}</NeTableHeadCell>
        <NeTableHeadCell>{{ t('admin_control.access') }}</NeTableHeadCell>
        <NeTableHeadCell>
          <span class="sr-only">{{ t('common.actions') }}</span>
        </NeTableHeadCell>
      </NeTableHead>
      <NeTableBody>
        <NeTableRow
          v-for="admin in localAdmins"
          :key="admin.username"
          :data-testid="`local-admin-${admin.username}`"
        >
          <NeTableCell :data-label="t('common.name')">
            <span class="text-primary-neutral wrap-anywhere">{{ admin.username }}</span>
          </NeTableCell>
          <NeTableCell :data-label="t('admin_control.access')">
            <div class="flex flex-wrap gap-1">
              <NeBadgeV2 v-if="admin.readOnly" kind="amber" size="xs">
                {{ t('admin_control.read_only_badge') }}
              </NeBadgeV2>
              <NeBadgeV2 v-if="isFullAccess(admin.permissions)" kind="indigo" size="xs">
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
            </div>
          </NeTableCell>
          <NeTableCell :data-label="t('common.actions')">
            <div class="-ml-2.5 flex items-center gap-2 xl:ml-0 xl:justify-end">
              <NeButton v-if="canConvert" kind="tertiary" @click="emit('convert', admin)">
                <template #prefix>
                  <FontAwesomeIcon :icon="faRepeat" class="size-4" aria-hidden="true" />
                </template>
                {{ t('admin_control.convert_to_domain_user') }}
                <span class="sr-only">{{ admin.username }}</span>
              </NeButton>
              <div class="flex w-10 shrink-0 justify-end">
                <NeDropdown
                  :items="menuItems(admin)"
                  :align-to-right="true"
                  :open-menu-aria-label="
                    t('admin_control.local_admin_actions', { name: admin.username })
                  "
                />
              </div>
            </div>
          </NeTableCell>
        </NeTableRow>
      </NeTableBody>
    </NeTable>
  </div>
</template>
