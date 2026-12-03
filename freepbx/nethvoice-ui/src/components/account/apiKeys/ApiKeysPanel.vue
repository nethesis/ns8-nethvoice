<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation, useQueryCache } from '@pinia/colada'
import {
  formatDateTimeNoSeconds,
  formatRelativeTime,
  NeButton,
  NeEmptyState,
  NeHeading,
  NeSortDropdown,
  NeTable,
  NeTableBody,
  NeTableCell,
  NeTableHead,
  NeTableHeadCell,
  NeTableRow,
  NeTextInput,
  type SortEvent,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faBan,
  faCircleCheck,
  faCirclePlus,
  faCircleXmark,
  faClock,
  faKey,
  faMagnifyingGlass,
  faTrash,
} from '@fortawesome/free-solid-svg-icons'
import DeleteObjectModal from '@/components/common/DeleteObjectModal.vue'
import LoadError from '@/components/common/LoadError.vue'
import TablePaginator from '@/components/common/TablePaginator.vue'
import CreateApiKeyDrawer from './CreateApiKeyDrawer.vue'
import { useClientPagination } from '@/composables/useClientPagination'
import * as v from 'valibot'
import { paginationFields, textField, useViewState, valueField } from '@/composables/useViewState'
import { PAGE_SIZES } from '@/lib/common'
import {
  API_KEYS_KEY,
  canRemoveApiKey,
  filterApiKeys,
  getApiKeyStatus,
  maskApiKey,
  removeApiKey,
  revokeApiKey,
  sortApiKeys,
  type ApiKey,
  type ApiKeySortKey,
  type ApiKeyStatus,
} from '@/lib/account/apiKeys'
import { useApiKeys } from '@/queries/account/apiKeys'
import { describeError, useNotificationsStore } from '@/stores/notifications'
import UpdatingTableContainer from '@/components/common/UpdatingTableContainer.vue'

const SORT_KEYS: ApiKeySortKey[] = ['name', 'mode', 'last_used_at', 'expires_at', 'status']

const { t, locale } = useI18n()
const queryCache = useQueryCache()
const notificationsStore = useNotificationsStore()
const { state, asyncStatus, refetch } = useApiKeys()

const isShownCreateDrawer = ref(false)
const keyToRevoke = ref<ApiKey | null>(null)
const keyToRemove = ref<ApiKey | null>(null)
const textFilter = ref('')
const sortKey = ref<ApiKeySortKey>('status')
const sortDescending = ref(false)

const apiKeys = computed(() => state.value.data ?? [])
const filteredKeys = computed(() => filterApiKeys(apiKeys.value, textFilter.value))
const sortedKeys = computed(() =>
  sortApiKeys(filteredKeys.value, sortKey.value, sortDescending.value),
)
const { pageNum, pageSize, page: keysPage } = useClientPagination(sortedKeys)

const isLoading = computed(() => state.value.status === 'pending')
const hasNoKeys = computed(() => state.value.status === 'success' && apiKeys.value.length === 0)
const hasNoMatch = computed(() => apiKeys.value.length > 0 && filteredKeys.value.length === 0)
const isTableShown = computed(() => isLoading.value || filteredKeys.value.length > 0)
const isUpdating = computed(
  () => state.value.status === 'success' && asyncStatus.value === 'loading',
)

const sortOptions = computed(() => [
  { id: 'name', label: t('settings.api_keys.name') },
  { id: 'mode', label: t('settings.api_keys.mode') },
  { id: 'last_used_at', label: t('settings.api_keys.last_used') },
  { id: 'expires_at', label: t('settings.api_keys.expires') },
  { id: 'status', label: t('settings.api_keys.status') },
])

const sortKeyModel = computed({
  get: () => sortKey.value,
  set: (value: string | undefined) => {
    sortKey.value = SORT_KEYS.find((key) => key === value) ?? 'status'
  },
})

watch([textFilter, sortKey, sortDescending], () => {
  pageNum.value = 1
})

useViewState(
  'apiKeysTable',
  {
    text: textField(textFilter),
    sortKey: valueField(sortKey, v.picklist(SORT_KEYS)),
    sortDescending: valueField(sortDescending, v.boolean()),
    ...paginationFields(pageNum, pageSize, () => sortedKeys.value.length),
  },
  { ready: () => state.value.data !== undefined },
)

const STATUS_ICONS: Record<ApiKeyStatus, { icon: typeof faCircleCheck; class: string }> = {
  active: { icon: faCircleCheck, class: 'text-icon-enabled' },
  expired: { icon: faClock, class: 'text-amber-700 dark:text-amber-500' },
  revoked: { icon: faCircleXmark, class: 'text-icon-neutral' },
}

function onSort(event: SortEvent) {
  sortKeyModel.value = event.key
  sortDescending.value = event.descending
}

function resetFilters() {
  textFilter.value = ''
}

function formatDate(value: string) {
  return formatDateTimeNoSeconds(new Date(value), locale.value)
}

function formatRelative(value: string) {
  return formatRelativeTime(new Date(value), locale.value)
}

function askRevoke(key: ApiKey) {
  revokeReset()
  keyToRevoke.value = key
}

const {
  mutate: revokeMutate,
  isLoading: revoking,
  error: revokeError,
  reset: revokeReset,
} = useMutation({
  mutation: (key: ApiKey) => revokeApiKey(key.id),
  onSuccess(_data, key) {
    keyToRevoke.value = null
    setTimeout(() => {
      notificationsStore.createNotification({
        kind: 'success',
        title: t('settings.api_keys.key_revoked'),
        description: t('settings.api_keys.key_revoked_description', { name: key.name }),
      })
    }, 500)
  },
  onSettled: () => {
    queryCache.invalidateQueries({ key: [API_KEYS_KEY] })
  },
})

function confirmRevoke() {
  if (keyToRevoke.value && !revoking.value) {
    revokeMutate(keyToRevoke.value)
  }
}

function askRemove(key: ApiKey) {
  removeReset()
  keyToRemove.value = key
}

const {
  mutate: removeMutate,
  isLoading: removing,
  error: removeError,
  reset: removeReset,
} = useMutation({
  mutation: (key: ApiKey) => removeApiKey(key.id),
  onSuccess(_data, key) {
    keyToRemove.value = null
    setTimeout(() => {
      notificationsStore.createNotification({
        kind: 'success',
        title: t('settings.api_keys.key_removed'),
        description: t('settings.api_keys.key_removed_description', { name: key.name }),
      })
    }, 500)
  },
  onSettled: () => {
    queryCache.invalidateQueries({ key: [API_KEYS_KEY] })
  },
})

function confirmRemove() {
  if (keyToRemove.value && !removing.value) {
    removeMutate(keyToRemove.value)
  }
}
</script>

<template>
  <div>
    <NeHeading tag="h4" class="mb-5">{{ t('settings.api_keys.api_keys') }}</NeHeading>
    <div class="mb-8 flex flex-col items-start justify-between gap-6 xl:flex-row">
      <p class="text-tertiary-neutral max-w-2xl">{{ t('settings.api_keys.description') }}</p>
      <NeButton
        kind="primary"
        size="lg"
        class="shrink-0"
        :disabled="state.status === 'pending'"
        @click="isShownCreateDrawer = true"
      >
        <template #prefix>
          <FontAwesomeIcon :icon="faCirclePlus" class="size-4" aria-hidden="true" />
        </template>
        {{ t('settings.api_keys.create_api_key') }}
      </NeButton>
    </div>
    <div class="flex flex-col gap-6">
      <LoadError
        v-if="state.status === 'error'"
        :error="state.error"
        :title="t('settings.api_keys.cannot_load')"
        @retry="refetch()"
      />
      <div v-if="apiKeys.length > 0" class="flex flex-wrap items-end gap-4">
        <NeTextInput
          v-model="textFilter"
          is-search
          :placeholder="t('settings.api_keys.filter_api_keys')"
          :aria-label="t('settings.api_keys.filter_api_keys')"
          :clear-search-label="t('ne_text_input.clear_search')"
          class="max-w-48 sm:max-w-sm"
          @blur="textFilter = textFilter.trim()"
        />
        <NeSortDropdown
          v-model:sort-key="sortKeyModel"
          v-model:sort-descending="sortDescending"
          :label="t('sort.sort_by')"
          :options="sortOptions"
          :open-menu-aria-label="t('ne_dropdown.open_menu')"
          :sort-by-label="t('sort.sort_by')"
          :sort-direction-label="t('sort.direction')"
          :ascending-label="t('sort.ascending')"
          :descending-label="t('sort.descending')"
        />
        <NeButton kind="tertiary" @click="resetFilters">
          {{ t('common.reset_filters') }}
        </NeButton>
      </div>
      <NeEmptyState
        v-if="hasNoKeys"
        :title="t('settings.api_keys.no_keys')"
        :description="t('settings.api_keys.no_keys_description')"
        :icon="faKey"
        class="elevation-0"
      />
      <NeEmptyState
        v-else-if="hasNoMatch"
        :title="t('settings.api_keys.no_keys_found')"
        :description="t('common.try_changing_search_filters')"
        :icon="faMagnifyingGlass"
        class="elevation-0"
      >
        <NeButton kind="tertiary" @click="resetFilters">{{ t('common.reset_filters') }}</NeButton>
      </NeEmptyState>
      <UpdatingTableContainer v-if="isTableShown" :updating="isUpdating">
        <NeTable
          :sort-key="sortKey"
          :sort-descending="sortDescending"
          :aria-label="t('settings.api_keys.api_keys')"
          card-breakpoint="xl"
          :loading="isLoading"
          :skeleton-columns="6"
          :skeleton-rows="5"
        >
          <NeTableHead>
            <NeTableHeadCell sortable column-key="name" @sort="onSort">
              {{ t('settings.api_keys.name') }}
            </NeTableHeadCell>
            <NeTableHeadCell sortable column-key="mode" @sort="onSort">
              {{ t('settings.api_keys.mode') }}
            </NeTableHeadCell>
            <NeTableHeadCell sortable column-key="last_used_at" @sort="onSort">
              {{ t('settings.api_keys.last_used') }}
            </NeTableHeadCell>
            <NeTableHeadCell sortable column-key="expires_at" @sort="onSort">
              {{ t('settings.api_keys.expires') }}
            </NeTableHeadCell>
            <NeTableHeadCell sortable column-key="status" @sort="onSort">
              {{ t('settings.api_keys.status') }}
            </NeTableHeadCell>
            <NeTableHeadCell>
              <span class="sr-only">{{ t('common.actions') }}</span>
            </NeTableHeadCell>
          </NeTableHead>
          <NeTableBody>
            <NeTableRow v-for="key in keysPage" :key="key.id" data-testid="api-key-row">
              <NeTableCell :data-label="t('settings.api_keys.name')">
                <div class="flex flex-col">
                  <span class="wrap-anywhere">{{ key.name }}</span>
                  <span class="text-tertiary-neutral font-mono">{{ maskApiKey(key) }}</span>
                </div>
              </NeTableCell>
              <NeTableCell :data-label="t('settings.api_keys.mode')">
                {{
                  key.mode === 'write'
                    ? t('settings.api_keys.mode_write')
                    : t('settings.api_keys.mode_read')
                }}
              </NeTableCell>
              <NeTableCell :data-label="t('settings.api_keys.last_used')">
                <div v-if="key.last_used_at" class="flex flex-col">
                  <span>{{ formatRelative(key.last_used_at) }}</span>
                  <span class="text-tertiary-neutral">{{ formatDate(key.last_used_at) }}</span>
                </div>
                <span v-else>{{ t('settings.api_keys.never_used') }}</span>
              </NeTableCell>
              <NeTableCell :data-label="t('settings.api_keys.expires')">
                <div v-if="key.revoked_at" class="flex flex-col" data-testid="api-key-expiry">
                  <span>{{
                    t('settings.api_keys.revoked_on', { date: formatDate(key.revoked_at) })
                  }}</span>
                  <span class="text-tertiary-neutral">{{ formatRelative(key.revoked_at) }}</span>
                </div>
                <div v-else class="flex flex-col" data-testid="api-key-expiry">
                  <span>{{ formatRelative(key.expires_at) }}</span>
                  <span class="text-tertiary-neutral">{{ formatDate(key.expires_at) }}</span>
                </div>
              </NeTableCell>
              <NeTableCell :data-label="t('settings.api_keys.status')">
                <div class="flex items-center gap-2">
                  <FontAwesomeIcon
                    :icon="STATUS_ICONS[getApiKeyStatus(key)].icon"
                    :class="['size-4 shrink-0', STATUS_ICONS[getApiKeyStatus(key)].class]"
                    aria-hidden="true"
                  />
                  {{ t(`settings.api_keys.status_${getApiKeyStatus(key)}`) }}
                </div>
              </NeTableCell>
              <NeTableCell :data-label="t('common.actions')">
                <div class="-ml-2.5 flex gap-2 xl:ml-0 xl:justify-end">
                  <NeButton
                    v-if="getApiKeyStatus(key) === 'active'"
                    kind="tertiary"
                    @click="askRevoke(key)"
                  >
                    <template #prefix>
                      <FontAwesomeIcon :icon="faBan" class="size-4" aria-hidden="true" />
                    </template>
                    {{ t('settings.api_keys.revoke') }}
                    <span class="sr-only">{{ key.name }}</span>
                  </NeButton>
                  <NeButton
                    v-else-if="canRemoveApiKey(key)"
                    kind="tertiary"
                    @click="askRemove(key)"
                  >
                    <template #prefix>
                      <FontAwesomeIcon :icon="faTrash" class="size-4" aria-hidden="true" />
                    </template>
                    {{ t('common.remove') }}
                    <span class="sr-only">{{ key.name }}</span>
                  </NeButton>
                </div>
              </NeTableCell>
            </NeTableRow>
          </NeTableBody>
          <template v-if="filteredKeys.length > PAGE_SIZES[0]" #paginator>
            <TablePaginator
              v-model:page-num="pageNum"
              v-model:page-size="pageSize"
              :total-rows="filteredKeys.length"
            />
          </template>
        </NeTable>
      </UpdatingTableContainer>
    </div>
    <CreateApiKeyDrawer :is-shown="isShownCreateDrawer" @close="isShownCreateDrawer = false" />
    <DeleteObjectModal
      :visible="keyToRevoke !== null"
      :title="t('settings.api_keys.revoke_api_key')"
      :primary-label="t('settings.api_keys.revoke')"
      :deleting="revoking"
      :confirmation-message="
        t('settings.api_keys.revoke_confirmation', { name: keyToRevoke?.name ?? '' })
      "
      :error-title="revokeError ? t('settings.api_keys.cannot_revoke') : ''"
      :error-description="revokeError ? describeError(revokeError) : ''"
      @close="keyToRevoke = null"
      @primary-click="confirmRevoke"
    />
    <DeleteObjectModal
      :visible="keyToRemove !== null"
      :title="t('settings.api_keys.remove_api_key')"
      :primary-label="t('common.remove')"
      :deleting="removing"
      :confirmation-message="
        t('settings.api_keys.remove_confirmation', { name: keyToRemove?.name ?? '' })
      "
      :error-title="removeError ? t('settings.api_keys.cannot_remove') : ''"
      :error-description="removeError ? describeError(removeError) : ''"
      @close="keyToRemove = null"
      @primary-click="confirmRemove"
    />
  </div>
</template>
