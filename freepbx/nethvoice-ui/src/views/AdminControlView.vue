<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import PageTitle from '@/components/common/PageTitle.vue'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCirclePlus, faMagnifyingGlass, faShieldHalved } from '@fortawesome/free-solid-svg-icons'
import {
  NeButton,
  NeDropdownFilterV2,
  NeEmptyState,
  NeInlineNotification,
  NeSortDropdown,
  NeTextInput,
  type NeDropdownFilterV2Option,
} from '@nethesis/vue-components'
import AdminDrawer from '@/components/admins/AdminDrawer.vue'
import AdminsTable from '@/components/admins/AdminsTable.vue'
import RemoveAdminModal from '@/components/admins/RemoveAdminModal.vue'
import ResetTwoFactorModal from '@/components/admins/ResetTwoFactorModal.vue'
import LoadError from '@/components/common/LoadError.vue'
import UpdatingTableContainer from '@/components/common/UpdatingTableContainer.vue'
import { optionsField, textField, useViewState } from '@/composables/useViewState'
import { byNumber, byText, sortRows, useTableSort } from '@/composables/useTableSort'
import { matchesText } from '@/lib/common'
import {
  ACCESS_LEVEL_LABELS,
  ACCESS_LEVELS,
  getAccessLevel,
  type AdminAccount,
} from '@/lib/admins/admins'
import { useAdminControl } from '@/queries/admins/admins'
import { useLoginStore } from '@/stores/login'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'

const ADMIN_SORT_KEYS = ['name', 'access'] as const

const { t } = useI18n()
const runtimeConfigStore = useRuntimeConfigStore()
const loginStore = useLoginStore()
const { state, asyncStatus, refetch } = useAdminControl()

const currentAdmin = ref<AdminAccount | undefined>()
const isShownDrawer = ref(false)
const isShownRemoveModal = ref(false)
const isShownResetTwoFactorModal = ref(false)
const textFilter = ref('')
const accessFilter = ref<NeDropdownFilterV2Option[]>([])

const brand = computed(() => runtimeConfigStore.config.brandName)
const control = computed(() => state.value.data)
const admins = computed(() => control.value?.admins ?? [])
const loading = computed(() => state.value.status === 'pending')
const loadError = computed(() => (state.value.status === 'error' ? state.value.error : null))
const storeUnavailable = computed(() => control.value?.storeAvailable === false)

const isUpdating = computed(
  () => state.value.status === 'success' && asyncStatus.value === 'loading',
)

const accessFilterOptions = computed<NeDropdownFilterV2Option[]>(() =>
  ACCESS_LEVELS.map((level) => ({
    id: level,
    label: t(ACCESS_LEVEL_LABELS[level], { brand: brand.value }),
  })),
)

const { sortKey, sortDescending, setSortKey, setSortDescending, onSort, resetSort, sortFields } =
  useTableSort(ADMIN_SORT_KEYS, undefined)

const sortOptions = computed(() => [
  { id: 'name', label: t('common.name') },
  { id: 'access', label: t('admin_control.access') },
])

const filteredAdmins = computed(() => {
  const levels = accessFilter.value.map((option) => option.id)

  return admins.value.filter(
    (admin) =>
      matchesText(textFilter.value, admin.displayName, admin.username) &&
      (levels.length === 0 || levels.includes(getAccessLevel(admin))),
  )
})

const sortedAdmins = computed(() =>
  sortRows(
    filteredAdmins.value,
    sortKey.value,
    sortDescending.value,
    {
      name: byText((admin: AdminAccount) => admin.displayName || admin.username),
      access: byNumber((admin: AdminAccount) => ACCESS_LEVELS.indexOf(getAccessLevel(admin))),
    },
    'name',
  ),
)

useViewState(
  'adminsTable',
  {
    text: textField(textFilter),
    access: optionsField(accessFilter, () => accessFilterOptions.value),
    ...sortFields,
  },
  { ready: () => !loading.value },
)

const isNoDataEmptyStateShown = computed(
  () => state.value.status === 'success' && admins.value.length === 0,
)

const isNoMatchEmptyStateShown = computed(
  () => control.value !== undefined && admins.value.length > 0 && filteredAdmins.value.length === 0,
)

const isToolbarShown = computed(() => control.value !== undefined && admins.value.length > 0)

const isTableShown = computed(
  () => loading.value || (control.value !== undefined && filteredAdmins.value.length > 0),
)

function resetFilters() {
  textFilter.value = ''
  accessFilter.value = []
  resetSort()
}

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
    <PageTitle class="mb-7">{{ t('admin_control.title') }}</PageTitle>
    <div class="mb-8 flex flex-col items-start justify-between gap-6 xl:flex-row">
      <p class="text-tertiary-neutral max-w-2xl">
        {{ t('admin_control.description', { brand }) }}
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
    <div v-if="!loadError || control" class="flex flex-col gap-6">
      <NeInlineNotification
        v-if="storeUnavailable"
        kind="error"
        :title="t('admin_control.store_unavailable_title')"
        :description="t('admin_control.store_unavailable_description')"
        data-testid="admin-control-store-unavailable"
      />
      <div v-if="isToolbarShown" class="flex flex-wrap items-center gap-4">
        <NeTextInput
          v-model="textFilter"
          is-search
          :placeholder="t('admin_control.filter_users')"
          :aria-label="t('admin_control.filter_users')"
          :clear-search-label="t('ne_text_input.clear_search')"
          class="max-w-48 sm:max-w-sm"
          @blur="textFilter = textFilter.trim()"
        />
        <NeDropdownFilterV2
          v-model="accessFilter"
          kind="checkbox"
          :label="t('admin_control.access')"
          :options="accessFilterOptions"
          :clear-filter-label="t('ne_dropdown_filter.clear_selection')"
          :open-menu-aria-label="t('ne_dropdown_filter.open_filter')"
          :no-options-label="t('ne_dropdown_filter.no_options')"
          :more-options-hidden-label="t('ne_dropdown_filter.more_options_hidden')"
          :clear-search-label="t('ne_dropdown_filter.clear_search')"
        />
        <NeSortDropdown
          :sort-key="sortKey"
          :sort-descending="sortDescending"
          :label="t('sort.sort')"
          :options="sortOptions"
          :open-menu-aria-label="t('ne_dropdown.open_menu')"
          :sort-by-label="t('sort.sort_by')"
          :sort-direction-label="t('sort.direction')"
          :ascending-label="t('sort.ascending')"
          :descending-label="t('sort.descending')"
          @update:sort-key="setSortKey"
          @update:sort-descending="setSortDescending"
        />
        <NeButton kind="tertiary" @click="resetFilters">
          {{ t('common.reset_filters') }}
        </NeButton>
      </div>
      <NeEmptyState
        v-if="isNoDataEmptyStateShown"
        :title="t('admin_control.no_admins')"
        :icon="faShieldHalved"
        class="bg-elevation-2"
      >
        <NeButton kind="primary" size="lg" :disabled="storeUnavailable" @click="showAddDrawer">
          <template #prefix>
            <FontAwesomeIcon :icon="faCirclePlus" class="size-4" aria-hidden="true" />
          </template>
          {{ t('admin_control.add_admin') }}
        </NeButton>
      </NeEmptyState>
      <NeEmptyState
        v-else-if="isNoMatchEmptyStateShown"
        :title="t('admin_control.no_admins_found')"
        :description="t('common.try_changing_search_filters')"
        :icon="faMagnifyingGlass"
        class="bg-elevation-0"
        data-testid="admin-control-no-match"
      >
        <NeButton kind="tertiary" size="lg" @click="resetFilters">
          {{ t('common.reset_filters') }}
        </NeButton>
      </NeEmptyState>
      <UpdatingTableContainer v-if="isTableShown" :updating="isUpdating">
        <AdminsTable
          :admins="sortedAdmins"
          :loading="loading"
          :current-username="loginStore.username"
          :sort-key="sortKey"
          :sort-descending="sortDescending"
          @edit="showEditDrawer"
          @remove="showRemoveModal"
          @reset-two-factor="showResetTwoFactorModal"
          @sort="onSort"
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
