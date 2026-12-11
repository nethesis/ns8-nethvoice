<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import PageTitle from '@/components/common/PageTitle.vue'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCirclePlus } from '@fortawesome/free-solid-svg-icons'
import { NeButton, NeInlineNotification } from '@nethesis/vue-components'
import AdminDrawer from '@/components/admins/AdminDrawer.vue'
import AdminsTable from '@/components/admins/AdminsTable.vue'
import RemoveAdminModal from '@/components/admins/RemoveAdminModal.vue'
import ResetTwoFactorModal from '@/components/admins/ResetTwoFactorModal.vue'
import LoadError from '@/components/common/LoadError.vue'
import UpdatingTableContainer from '@/components/common/UpdatingTableContainer.vue'
import type { AdminAccount } from '@/lib/admins/admins'
import { useAdminControl } from '@/queries/admins/admins'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'

const { t } = useI18n()
const runtimeConfigStore = useRuntimeConfigStore()
const { state, asyncStatus, refetch } = useAdminControl()

const currentAdmin = ref<AdminAccount | undefined>()
const isShownDrawer = ref(false)
const isShownRemoveModal = ref(false)
const isShownResetTwoFactorModal = ref(false)

const control = computed(() => state.value.data)
const admins = computed(() => control.value?.admins ?? [])
const loading = computed(() => state.value.status === 'pending')
const loadError = computed(() => (state.value.status === 'error' ? state.value.error : null))
const storeUnavailable = computed(() => control.value?.storeAvailable === false)

const isUpdating = computed(
  () => state.value.status === 'success' && asyncStatus.value === 'loading',
)

function showAddDrawer() {
  currentAdmin.value = undefined
  isShownDrawer.value = true
}

function showEditDrawer(admin: AdminAccount) {
  currentAdmin.value = admin
  isShownDrawer.value = true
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
    <PageTitle class="mb-8">{{ t('admin_control.title') }}</PageTitle>
    <div class="mb-4 flex flex-col items-start justify-between gap-6 xl:flex-row">
      <p class="text-tertiary-neutral max-w-2xl">
        {{ t('admin_control.description', { brand: runtimeConfigStore.config.brandName }) }}
      </p>
      <NeButton
        v-if="!loadError || control"
        kind="primary"
        size="lg"
        class="shrink-0"
        :disabled="loading || storeUnavailable"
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
        v-if="storeUnavailable"
        kind="error"
        :title="t('admin_control.store_unavailable_title')"
        :description="t('admin_control.store_unavailable_description')"
        data-testid="admin-control-store-unavailable"
      />
      <UpdatingTableContainer :updating="isUpdating">
        <AdminsTable
          :admins="admins"
          :loading="loading"
          @add="showAddDrawer"
          @edit="showEditDrawer"
          @remove="showRemoveModal"
          @reset-two-factor="showResetTwoFactorModal"
        />
      </UpdatingTableContainer>
    </div>
    <AdminDrawer
      :is-shown="isShownDrawer"
      :current-admin="currentAdmin"
      :control="control"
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
  </div>
</template>
