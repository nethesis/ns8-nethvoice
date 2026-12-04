<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NeButton,
  NeDropdown,
  NeEmptyState,
  NeInlineNotification,
  NeTable,
  NeTableBody,
  NeTableCell,
  NeTableHead,
  NeSortDropdown,
  NeTableHeadCell,
  NeTableRow,
  NeTextInput,
  type NeDropdownItem,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faCircleArrowDown,
  faCirclePlus,
  faEthernet,
  faEye,
  faMagnifyingGlass,
  faPenToSquare,
  faPhone,
  faTrash,
} from '@fortawesome/free-solid-svg-icons'
import ClickToCopy from '@/components/common/ClickToCopy.vue'
import LoadError from '@/components/common/LoadError.vue'
import TablePaginator from '@/components/common/TablePaginator.vue'
import CallThroughTrunkModal from './CallThroughTrunkModal.vue'
import GatewayDrawer from './GatewayDrawer.vue'
import DeleteGatewayModal from './DeleteGatewayModal.vue'
import TrunkStatusIndicator from './TrunkStatusIndicator.vue'
import {
  filterGateways,
  formatMacAddress,
  getGatewayConfigFile,
  getGatewayLabel,
  getGatewayModelDescription,
  getGatewayStatus,
  hasGatewayLines,
  type Gateway,
} from '@/lib/trunks/gateways'
import { TRUNKS_LIVE_STATE_REFRESH_INTERVAL } from '@/lib/trunks/liveState'
import { canCallThroughTrunks, getCallableLines, getGatewayCallLines } from '@/lib/trunks/trunkCall'
import { useGatewayModels, useGateways } from '@/queries/trunks/gateways'
import { useTrunks, useTrunksLiveState } from '@/queries/trunks/trunks'
import { usePermissions, useSectionReadOnly } from '@/queries/permissions/me'
import { useClientPagination } from '@/composables/useClientPagination'
import { paginationFields, textField, useViewState } from '@/composables/useViewState'
import { byText, sortRows, useTableSort } from '@/composables/useTableSort'
import LiveDataUnavailableNotice from '@/components/common/LiveDataUnavailableNotice.vue'
import { usePolling } from '@/composables/usePolling'
import { describeError, useNotificationsStore } from '@/stores/notifications'
import UpdatingTableContainer from '@/components/common/UpdatingTableContainer.vue'

const { variant = 'admin' } = defineProps<{ variant?: 'admin' | 'setup' }>()

const showsLiveStatus = variant === 'admin'

const { t } = useI18n()
const notificationsStore = useNotificationsStore()
const {
  state: gatewaysState,
  asyncStatus: gatewaysAsyncStatus,
  refetch: refetchGateways,
} = useGateways()
const { state: modelsState, refetch: refetchModels } = useGatewayModels()
const { state: trunksState } = useTrunks()
const {
  state: liveState,
  asyncStatus: liveAsyncStatus,
  refetch: refetchLiveState,
} = useTrunksLiveState()

const textFilter = ref('')
const currentGateway = ref<Gateway | undefined>()
const isShownDrawer = ref(false)
const isShownDeleteModal = ref(false)
const isShownCallModal = ref(false)
const downloadingId = ref<number | undefined>()

const loadError = computed(() => gatewaysState.value.error)

const isLoading = computed(
  () => gatewaysState.value.status === 'pending' || modelsState.value.status === 'pending',
)

const isLoaded = computed(() => !isLoading.value && gatewaysState.value.data !== undefined)

const gateways = computed(() => gatewaysState.value.data ?? [])

const { can, permissions } = usePermissions()
const readOnly = useSectionReadOnly('trunks')

usePolling(
  () => {
    if (showsLiveStatus && can('trunks')) {
      refetchLiveState()
    }
  },
  TRUNKS_LIVE_STATE_REFRESH_INTERVAL,
  () => gateways.value.length > 0,
)

const models = computed(() => modelsState.value.data ?? [])

const existingMacAddresses = computed(() => gateways.value.map((gateway) => gateway.macAddress))

const GATEWAY_SORT_KEYS = ['name', 'ipAddress', 'macAddress'] as const

const { sortKey, sortDescending, setSortKey, setSortDescending, onSort, sortFields } = useTableSort(
  GATEWAY_SORT_KEYS,
  undefined,
)

const sortOptions = computed(() => [
  { id: 'name', label: t('trunks.trunk') },
  { id: 'ipAddress', label: t('trunks.physical.ip_address_column') },
  { id: 'macAddress', label: t('trunks.physical.mac_column') },
])

const filteredGateways = computed(() => {
  const filtered = filterGateways(gateways.value, textFilter.value, models.value)

  return variant === 'admin'
    ? sortRows(
        filtered,
        sortKey.value,
        sortDescending.value,
        {
          name: byText((gateway: Gateway) => getGatewayLabel(gateway, models.value)),
          ipAddress: byText((gateway: Gateway) => gateway.ipAddress),
          macAddress: byText((gateway: Gateway) => gateway.macAddress),
        },
        'name',
      )
    : filtered
})

const { pageNum, pageSize, page } = useClientPagination(filteredGateways)

const liveData = computed(() =>
  liveState.value.status === 'error' ? undefined : liveState.value.data,
)

const isNoDataEmptyStateShown = computed(
  () => isLoaded.value && !loadError.value && gateways.value.length === 0,
)

const emptyStateDescription = computed(() =>
  variant === 'admin' ? '' : t('trunks.physical.no_trunks_setup_description'),
)

const isNoMatchEmptyStateShown = computed(
  () =>
    isLoaded.value &&
    !loadError.value &&
    gateways.value.length > 0 &&
    filteredGateways.value.length === 0,
)

const isTableShown = computed(
  () => isLoading.value || (isLoaded.value && filteredGateways.value.length > 0),
)

const isUpdating = computed(
  () =>
    isLoaded.value &&
    gateways.value.length > 0 &&
    (gatewaysAsyncStatus.value === 'loading' || liveAsyncStatus.value === 'loading'),
)

const isCreateActionShown = computed(() => !isNoDataEmptyStateShown.value && !readOnly.value)

const currentLabel = computed(() =>
  currentGateway.value ? getGatewayLabel(currentGateway.value, models.value) : '',
)

watch([textFilter, sortKey, sortDescending], () => {
  pageNum.value = 1
})

useViewState(
  variant === 'admin' ? 'physicalTrunksTable' : undefined,
  {
    text: textField(textFilter),
    ...sortFields,
    ...paginationFields(pageNum, pageSize, () => filteredGateways.value.length),
  },
  { ready: () => isLoaded.value },
)

function retry() {
  refetchGateways()
  refetchModels()
}

function showCreateDrawer() {
  currentGateway.value = undefined
  isShownDrawer.value = true
}

function showEditDrawer(gateway: Gateway) {
  currentGateway.value = gateway
  isShownDrawer.value = true
}

function showCallModal(gateway: Gateway) {
  currentGateway.value = gateway
  isShownCallModal.value = true
}

function getCallLines(gateway: Gateway) {
  return getCallableLines(getGatewayCallLines(gateway, trunksState.value.data ?? []))
}

const callLines = computed(() => (currentGateway.value ? getCallLines(currentGateway.value) : []))

function getCallUnavailableReason(gateway: Gateway): string {
  if (variant !== 'admin' || !hasGatewayLines(gateway)) {
    return ''
  }
  if (!canCallThroughTrunks(permissions.value)) {
    return t('trunks.call.not_allowed')
  }
  if (getCallLines(gateway).length > 0) {
    return ''
  }
  return getGatewayCallLines(gateway, trunksState.value.data ?? []).length > 0
    ? t('trunks.call.trunk_disabled')
    : t('trunks.call.gateway_without_lines')
}

function showDeleteModal(gateway: Gateway) {
  currentGateway.value = gateway
  isShownDeleteModal.value = true
}

async function downloadConfiguration(gateway: Gateway) {
  downloadingId.value = gateway.id

  try {
    const { file, fileName } = await getGatewayConfigFile(gateway)
    const url = URL.createObjectURL(file)
    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    link.click()
    URL.revokeObjectURL(url)
  } catch (error) {
    notificationsStore.createNotificationFromError(
      error,
      t('trunks.physical.cannot_download_configuration'),
    )
  } finally {
    downloadingId.value = undefined
  }
}

function getKebabMenuItems(gateway: Gateway): NeDropdownItem[] {
  return [
    {
      id: 'editTrunk',
      label: t('common.edit'),
      icon: faPenToSquare,
      action: () => showEditDrawer(gateway),
    },
    ...(variant === 'admin' && hasGatewayLines(gateway)
      ? [
          {
            id: 'callThroughTrunk',
            label: t('trunks.call.title'),
            icon: faPhone,
            disabled: getCallUnavailableReason(gateway) !== '',
            action: () => showCallModal(gateway),
          },
        ]
      : []),
    { id: 'divider-delete' },
    {
      id: 'deleteTrunk',
      label: t('common.delete'),
      icon: faTrash,
      danger: true,
      action: () => showDeleteModal(gateway),
    },
  ]
}

defineExpose({ showCreateDrawer, isCreateActionShown })
</script>

<template>
  <div>
    <div
      v-if="variant === 'admin' && !isNoDataEmptyStateShown"
      class="mb-4 flex flex-col items-start justify-between gap-4 sm:flex-row"
    >
      <p class="text-tertiary-neutral max-w-2xl">{{ t('trunks.physical.description') }}</p>
      <NeButton
        v-if="!readOnly"
        kind="primary"
        size="lg"
        class="shrink-0"
        @click="showCreateDrawer"
      >
        <template #prefix>
          <FontAwesomeIcon :icon="faCirclePlus" class="h-4 w-4" aria-hidden="true" />
        </template>
        {{ t('trunks.physical.add_physical_trunk') }}
      </NeButton>
    </div>
    <div class="flex flex-col gap-6">
      <div
        v-if="!isNoDataEmptyStateShown && (isLoading || isLoaded)"
        class="flex flex-wrap items-center justify-between gap-4"
      >
        <div class="flex flex-wrap items-center gap-4">
          <NeTextInput
            v-model="textFilter"
            is-search
            :placeholder="t('trunks.filter_placeholder')"
            :aria-label="t('trunks.physical.filter_trunks')"
            :clear-search-label="t('ne_text_input.clear_search')"
            class="max-w-48 sm:max-w-sm"
            @blur="textFilter = textFilter.trim()"
          />
          <NeSortDropdown
            v-if="variant === 'admin'"
            :sort-key="sortKey"
            :sort-descending="sortDescending"
            :label="t('sort.sort_by')"
            :options="sortOptions"
            :open-menu-aria-label="t('ne_dropdown.open_menu')"
            :sort-by-label="t('sort.sort_by')"
            :sort-direction-label="t('sort.direction')"
            :ascending-label="t('sort.ascending')"
            :descending-label="t('sort.descending')"
            @update:sort-key="setSortKey"
            @update:sort-descending="setSortDescending"
          />
        </div>
      </div>
      <LoadError
        v-if="loadError"
        :error="loadError"
        :title="t('trunks.physical.cannot_load_trunks')"
        @retry="retry"
      />
      <NeInlineNotification
        v-if="isLoaded && modelsState.status === 'error'"
        kind="warning"
        :title="t('trunks.physical.cannot_load_models')"
        :description="describeError(modelsState.error)"
        :primary-button-label="t('common.retry')"
        @primary-click="refetchModels()"
      />
      <NeEmptyState
        v-if="isNoDataEmptyStateShown"
        :title="t('trunks.physical.no_trunks')"
        :description="emptyStateDescription"
        :icon="faEthernet"
        :class="variant === 'admin' ? 'bg-elevation-0' : 'elevation-2'"
      >
        <div v-if="variant === 'admin'" class="text-tertiary-neutral -mt-4 mb-5 text-center">
          <p>{{ t('trunks.physical.empty_description_line_1') }}</p>
          <p>{{ t('trunks.physical.empty_description_line_2') }}</p>
        </div>
        <div v-if="!readOnly" class="flex justify-center">
          <NeButton
            :kind="variant === 'admin' ? 'primary' : 'secondary'"
            :size="variant === 'admin' ? 'lg' : 'md'"
            @click="showCreateDrawer"
          >
            <template #prefix>
              <FontAwesomeIcon :icon="faCirclePlus" class="h-4 w-4" aria-hidden="true" />
            </template>
            {{ t('trunks.physical.add_physical_trunk') }}
          </NeButton>
        </div>
      </NeEmptyState>
      <NeEmptyState
        v-else-if="isNoMatchEmptyStateShown"
        :title="t('trunks.physical.no_trunks_found')"
        :description="t('common.try_different_words')"
        :icon="faMagnifyingGlass"
        :class="variant === 'admin' ? 'bg-elevation-0' : 'elevation-2'"
      >
        <NeButton kind="tertiary" size="lg" @click="textFilter = ''">
          {{ t('common.clear_filter') }}
        </NeButton>
      </NeEmptyState>
      <LiveDataUnavailableNotice
        v-if="showsLiveStatus && gateways.length > 0 && liveState.status === 'error'"
      />
      <UpdatingTableContainer v-if="isTableShown" :updating="variant === 'admin' && isUpdating">
        <NeTable
          :aria-label="t('trunks.physical_trunks')"
          card-breakpoint="xl"
          :loading="isLoading"
          :skeleton-columns="showsLiveStatus ? 5 : 4"
          :skeleton-rows="3"
          :sort-key="variant === 'admin' ? sortKey : undefined"
          :sort-descending="sortDescending"
        >
          <NeTableHead>
            <NeTableHeadCell :sortable="variant === 'admin'" column-key="name" @sort="onSort">
              {{ t('trunks.trunk') }}
            </NeTableHeadCell>
            <NeTableHeadCell :sortable="variant === 'admin'" column-key="ipAddress" @sort="onSort">
              {{ t('trunks.physical.ip_address_column') }}
            </NeTableHeadCell>
            <NeTableHeadCell :sortable="variant === 'admin'" column-key="macAddress" @sort="onSort">
              {{ t('trunks.physical.mac_column') }}
            </NeTableHeadCell>
            <NeTableHeadCell v-if="showsLiveStatus">{{ t('common.status') }}</NeTableHeadCell>
            <NeTableHeadCell>
              <span class="sr-only">{{ t('common.actions') }}</span>
            </NeTableHeadCell>
          </NeTableHead>
          <NeTableBody>
            <NeTableRow v-for="item in page" :key="item.id">
              <NeTableCell :data-label="t('trunks.trunk')">
                <div class="flex flex-col">
                  <span>{{ item.manufacturer || '-' }}</span>
                  <span class="break-words">
                    {{ getGatewayModelDescription(item, models) || item.name }}
                  </span>
                </div>
              </NeTableCell>
              <NeTableCell :data-label="t('trunks.physical.ip_address_column')">
                <ClickToCopy v-if="item.ipAddress" :text="item.ipAddress" />
                <template v-else>-</template>
              </NeTableCell>
              <NeTableCell :data-label="t('trunks.physical.mac_column')">
                <ClickToCopy
                  v-if="formatMacAddress(item.macAddress)"
                  :text="formatMacAddress(item.macAddress)"
                />
                <template v-else>-</template>
              </NeTableCell>
              <NeTableCell v-if="showsLiveStatus" :data-label="t('common.status')">
                <TrunkStatusIndicator
                  :status="getGatewayStatus(item, trunksState.data, liveData)"
                />
              </NeTableCell>
              <NeTableCell :data-label="t('common.actions')">
                <div class="-ml-2.5 flex gap-2 lg:ml-0 lg:justify-end">
                  <NeButton
                    v-if="!readOnly"
                    kind="tertiary"
                    :loading="downloadingId === item.id"
                    :disabled="downloadingId === item.id"
                    @click="downloadConfiguration(item)"
                  >
                    <template #prefix>
                      <FontAwesomeIcon
                        :icon="faCircleArrowDown"
                        class="h-4 w-4"
                        aria-hidden="true"
                      />
                    </template>
                    {{ t('trunks.physical.download') }}
                    <span class="sr-only">{{ getGatewayLabel(item, models) }}</span>
                  </NeButton>
                  <NeButton v-if="readOnly" kind="tertiary" @click="showEditDrawer(item)">
                    <template #prefix>
                      <FontAwesomeIcon :icon="faEye" class="h-4 w-4" aria-hidden="true" />
                    </template>
                    {{ t('common.details') }}
                    <span class="sr-only">{{ getGatewayLabel(item, models) }}</span>
                  </NeButton>
                  <NeDropdown
                    v-else
                    :items="getKebabMenuItems(item)"
                    :align-to-right="true"
                    :open-menu-aria-label="
                      t('trunks.open_trunk_menu', { name: getGatewayLabel(item, models) })
                    "
                  >
                    <template v-if="getCallUnavailableReason(item)" #menuHeader>
                      <p
                        class="text-secondary-neutral max-w-xs px-4 py-2 text-sm"
                        :data-testid="`trunk-call-disabled-${item.id}`"
                      >
                        {{ getCallUnavailableReason(item) }}
                      </p>
                    </template>
                  </NeDropdown>
                </div>
              </NeTableCell>
            </NeTableRow>
          </NeTableBody>
          <template #paginator>
            <TablePaginator
              v-model:page-num="pageNum"
              v-model:page-size="pageSize"
              :total-rows="filteredGateways.length"
            />
          </template>
        </NeTable>
      </UpdatingTableContainer>
    </div>
    <GatewayDrawer
      :is-shown="isShownDrawer"
      :gateway="currentGateway"
      :existing-mac-addresses="existingMacAddresses"
      :read-only="readOnly"
      @close="isShownDrawer = false"
    />
    <DeleteGatewayModal
      :visible="isShownDeleteModal"
      :gateway="currentGateway"
      :label="currentLabel"
      @close="isShownDeleteModal = false"
    />
    <CallThroughTrunkModal
      :visible="isShownCallModal"
      :name="currentLabel"
      :lines="callLines"
      @close="isShownCallModal = false"
    />
  </div>
</template>
