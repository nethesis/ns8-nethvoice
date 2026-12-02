<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCirclePlus } from '@fortawesome/free-solid-svg-icons'
import { NeButton, NeCard, NeInlineNotification, NeSpinner } from '@nethesis/vue-components'
import AdminDrawer from '@/components/admins/AdminDrawer.vue'
import AdminsTable from '@/components/admins/AdminsTable.vue'
import LocalAdminsPanel from '@/components/admins/LocalAdminsPanel.vue'
import RemoveAdminModal from '@/components/admins/RemoveAdminModal.vue'
import ResetTwoFactorModal from '@/components/admins/ResetTwoFactorModal.vue'
import ClickToCopy from '@/components/common/ClickToCopy.vue'
import LoadError from '@/components/common/LoadError.vue'
import { useUpdatingIndicator } from '@/composables/useUpdatingIndicator'
import {
  FULL_ACCESS,
  READ_ONLY,
  type AdminAccount,
  type DomainGroup,
  type LocalAdmin,
} from '@/lib/admins/admins'
import { SUPERADMIN } from '@/lib/permissions/permissions'
import { useAdminControl } from '@/queries/admins/admins'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'

const { t } = useI18n()
const runtimeConfigStore = useRuntimeConfigStore()
const { state, asyncStatus, refetch } = useAdminControl()

const currentAdmin = ref<AdminAccount | undefined>()
const currentLocalAdmin = ref<LocalAdmin | undefined>()
const isShownDrawer = ref(false)
const isShownRemoveModal = ref(false)
const isShownRemoveLocalModal = ref(false)
const isShownResetTwoFactorModal = ref(false)

const control = computed(() => state.value.data)
const admins = computed(() => control.value?.admins ?? [])
const localAdmins = computed(() => control.value?.localAdmins ?? [])
const isExternal = computed(() => control.value?.reason === 'external')
const loading = computed(() => state.value.status === 'pending')
const loadError = computed(() => (state.value.status === 'error' ? state.value.error : null))

const isUpdatingShown = useUpdatingIndicator(
  () => state.value.status === 'success' && asyncStatus.value === 'loading',
)

const disabledReason = computed(() => {
  if (!control.value || control.value.manageable) {
    return ''
  }
  return control.value.reason === 'external'
    ? t('admin_control.reason_external')
    : t('admin_control.reason_unavailable')
})

const groupLabel = (permission: DomainGroup['permission']) => {
  if (permission === SUPERADMIN) {
    return t('admin_control.superadmin')
  }
  if (permission === READ_ONLY) {
    return t('admin_control.read_only')
  }
  return permission === FULL_ACCESS ? t('admin_control.full_access') : t(`${permission}.title`)
}

const groupStatus = (group: DomainGroup) => {
  if (group.exists === null || group.members === null) {
    return t('admin_control.group_unknown')
  }
  if (group.exists) {
    return t(
      'admin_control.group_members',
      { count: group.members.length, names: group.members.join(', ') },
      group.members.length,
    )
  }
  if (group.permission === SUPERADMIN) {
    return t('admin_control.group_not_found')
  }
  return isExternal.value
    ? t('admin_control.group_create_external')
    : t('admin_control.group_created_on_first_admin')
}

const groupRows = computed(() =>
  control.value?.prefix
    ? control.value.domainGroups.map((group) => ({
        permission: group.permission,
        label: groupLabel(group.permission),
        group: group.group,
        status: groupStatus(group),
      }))
    : [],
)

function showAddDrawer() {
  currentAdmin.value = undefined
  currentLocalAdmin.value = undefined
  isShownDrawer.value = true
}

function showEditDrawer(admin: AdminAccount) {
  currentAdmin.value = admin
  currentLocalAdmin.value = undefined
  isShownDrawer.value = true
}

function showConvertDrawer(admin: LocalAdmin) {
  currentAdmin.value = undefined
  currentLocalAdmin.value = admin
  isShownDrawer.value = true
}

function showRemoveLocalModal(admin: LocalAdmin) {
  currentLocalAdmin.value = admin
  isShownRemoveLocalModal.value = true
}

function showRemoveModal(admin: AdminAccount) {
  currentAdmin.value = admin
  isShownRemoveModal.value = true
}

function showResetTwoFactorModal(admin: AdminAccount) {
  currentAdmin.value = admin
  isShownResetTwoFactorModal.value = true
}
</script>

<template>
  <div>
    <h1 class="text-primary-neutral mb-7 text-2xl font-medium">{{ t('admin_control.title') }}</h1>
    <div class="mb-8 flex flex-col items-start justify-between gap-6 xl:flex-row">
      <p class="text-tertiary-neutral max-w-2xl">
        {{ t('admin_control.description', { brand: runtimeConfigStore.config.brandName }) }}
      </p>
      <NeButton
        v-if="!loadError || control"
        kind="primary"
        size="lg"
        class="shrink-0"
        :disabled="loading || disabledReason !== ''"
        @click="showAddDrawer"
      >
        <template #prefix>
          <FontAwesomeIcon :icon="faCirclePlus" class="size-4" aria-hidden="true" />
        </template>
        {{ t('admin_control.add_admin') }}
      </NeButton>
    </div>
    <LoadError
      v-if="loadError"
      :error="loadError"
      :title="t('admin_control.cannot_retrieve_admins')"
      :class="{ 'mb-8': control }"
      @retry="refetch()"
    />
    <div v-if="!loadError || control" class="flex flex-col gap-8">
      <NeInlineNotification
        v-if="control && !control.manageable"
        :kind="control.reason === 'external' ? 'info' : 'warning'"
        :title="
          control.reason === 'external'
            ? t('admin_control.external_title')
            : t('admin_control.unavailable_title')
        "
        :description="disabledReason"
        data-testid="admin-control-not-manageable"
      />
      <div class="flex flex-col gap-4">
        <div
          v-if="isUpdatingShown"
          role="status"
          class="text-tertiary-neutral flex items-center gap-2 text-sm"
        >
          <NeSpinner color="gray" size="4" />
          <span>{{ t('admin_control.updating') }}</span>
        </div>
        <AdminsTable
          :admins="admins"
          :loading="loading"
          :disabled-reason="disabledReason"
          @add="showAddDrawer"
          @edit="showEditDrawer"
          @remove="showRemoveModal"
          @reset-two-factor="showResetTwoFactorModal"
        />
      </div>
      <LocalAdminsPanel
        v-if="localAdmins.length > 0"
        :local-admins="localAdmins"
        :can-convert="control?.manageable === true"
        @convert="showConvertDrawer"
        @remove="showRemoveLocalModal"
      />
      <NeCard
        v-if="control && groupRows.length > 0"
        :title="t('admin_control.domain_groups')"
        :description="
          isExternal
            ? t('admin_control.domain_groups_description_external')
            : t('admin_control.domain_groups_description')
        "
        data-testid="admin-control-groups"
      >
        <dl class="mt-4 flex flex-col gap-4">
          <div
            v-for="row in groupRows"
            :key="row.permission"
            class="flex flex-col gap-1 sm:flex-row sm:gap-6"
            :data-testid="`admin-group-${row.permission}`"
          >
            <dt class="text-secondary-neutral shrink-0 text-sm sm:w-48">{{ row.label }}</dt>
            <dd class="flex min-w-0 flex-col gap-1 text-sm">
              <span class="text-primary-neutral wrap-anywhere">
                <ClickToCopy :text="row.group" />
              </span>
              <span class="text-secondary-neutral wrap-anywhere">{{ row.status }}</span>
            </dd>
          </div>
        </dl>
      </NeCard>
    </div>
    <AdminDrawer
      :is-shown="isShownDrawer"
      :current-admin="currentAdmin"
      :local-admin="currentLocalAdmin"
      :admins="admins"
      :local-admins="localAdmins"
      @close="isShownDrawer = false"
    />
    <RemoveAdminModal
      :visible="isShownRemoveModal"
      :admin="currentAdmin"
      @close="isShownRemoveModal = false"
    />
    <ResetTwoFactorModal
      :visible="isShownResetTwoFactorModal"
      :admin="currentAdmin"
      @close="isShownResetTwoFactorModal = false"
    />
    <RemoveAdminModal
      :visible="isShownRemoveLocalModal"
      :admin="currentLocalAdmin"
      local
      @close="isShownRemoveLocalModal = false"
    />
  </div>
</template>
