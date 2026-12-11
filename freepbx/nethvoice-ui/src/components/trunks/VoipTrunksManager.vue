<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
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
  NeTooltip,
  type NeDropdownItem,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faArrowRight,
  faCirclePlus,
  faEye,
  faLock,
  faMagnifyingGlass,
  faNetworkWired,
  faPenToSquare,
  faPhone,
  faTrash,
} from '@fortawesome/free-solid-svg-icons'
import LoadError from '@/components/common/LoadError.vue'
import TablePaginator from '@/components/common/TablePaginator.vue'
import CallThroughTrunkModal from './CallThroughTrunkModal.vue'
import CreateOrEditVoipTrunkDrawer from './CreateOrEditVoipTrunkDrawer.vue'
import DeleteVoipTrunkModal from './DeleteVoipTrunkModal.vue'
import TrunkStatusIndicator from './TrunkStatusIndicator.vue'
import {
  filterVoipTrunks,
  getTrunkManagement,
  getVoipTrunks,
  type Trunk,
} from '@/lib/trunks/trunks'
import { getCodecLabel, getProviderName } from '@/lib/trunks/providers'
import { canCallThroughTrunks, getCallableLines, getTrunkCallLines } from '@/lib/trunks/trunkCall'
import { getGatewayTrunkIds } from '@/lib/trunks/gateways'
import {
  getTrunkProviderStatus,
  getTrunkRegistrationStatus,
  TRUNKS_LIVE_STATE_REFRESH_INTERVAL,
} from '@/lib/trunks/liveState'
import { useTrunkProviders, useTrunks, useTrunksLiveState } from '@/queries/trunks/trunks'
import { useGateways } from '@/queries/trunks/gateways'
import { usePermissions, useSectionReadOnly } from '@/queries/permissions/me'
import { AGENTS_SECTION } from '@/lib/permissions/permissions'
import { useAgentsAvailability } from '@/queries/agents/agents'
import { useClientPagination } from '@/composables/useClientPagination'
import { paginationFields, textField, useViewState } from '@/composables/useViewState'
import { byText, sortRows, useTableSort } from '@/composables/useTableSort'
import { usePolling } from '@/composables/usePolling'
import { describeError } from '@/stores/notifications'
import UpdatingTableContainer from '@/components/common/UpdatingTableContainer.vue'
import { useCompactTable } from '@/composables/useCompactTable'
import EnabledStatus from '@/components/common/EnabledStatus.vue'

const { variant = 'admin' } = defineProps<{ variant?: 'admin' | 'setup' }>()

const showsLiveStatus = variant === 'admin'

const { t } = useI18n()

const compactTable = useCompactTable(useTemplateRef('voipTable'))
const { state: trunksState, asyncStatus: trunksAsyncStatus, refetch: refetchTrunks } = useTrunks()
const { state: gatewaysState, refetch: refetchGateways } = useGateways()
const { state: providersState } = useTrunkProviders()
const {
  state: liveState,
  asyncStatus: liveAsyncStatus,
  refetch: refetchLiveState,
} = useTrunksLiveState()

const { can, permissions } = usePermissions()
const { state: agentsAvailability } = useAgentsAvailability()
const router = useRouter()

const agentsAvailable = computed(
  () => variant === 'admin' && can(AGENTS_SECTION) && agentsAvailability.value.data === true,
)

function goToAgentTrunks() {
  router.push({ name: 'agents', params: { tab: 'trunks' } })
}
const readOnly = useSectionReadOnly('trunks')

const canCallTrunks = computed(() => canCallThroughTrunks(permissions.value))

usePolling(() => {
  if (showsLiveStatus && can('trunks')) {
    refetchLiveState()
  }
}, TRUNKS_LIVE_STATE_REFRESH_INTERVAL)

const textFilter = ref('')
const selectedTrunk = ref<Trunk | undefined>()
const currentTrunk = computed(() =>
  selectedTrunk.value
    ? ((trunksState.value.data ?? []).find((trunk) => trunk.id === selectedTrunk.value?.id) ??
      selectedTrunk.value)
    : undefined,
)
const isShownDrawer = ref(false)
const isShownDeleteModal = ref(false)
const isShownCallModal = ref(false)

const loadError = computed(() => trunksState.value.error)

const isLoading = computed(
  () => trunksState.value.status === 'pending' || gatewaysState.value.status === 'pending',
)

const voipTrunks = computed(() =>
  getVoipTrunks(
    trunksState.value.data ?? [],
    gatewaysState.value.data ? getGatewayTrunkIds(gatewaysState.value.data) : undefined,
  ),
)

const existingNames = computed(() => (trunksState.value.data ?? []).map((trunk) => trunk.name))

const TRUNK_SORT_KEYS = ['name', 'provider', 'phoneNumber'] as const

const { sortKey, sortDescending, setSortKey, setSortDescending, onSort, sortFields } = useTableSort(
  TRUNK_SORT_KEYS,
  undefined,
)

const sortOptions = computed(() => [
  { id: 'name', label: t('trunks.trunk') },
  { id: 'provider', label: t('trunks.voip.provider') },
  { id: 'phoneNumber', label: t('trunks.voip.phone_number') },
])

const filteredTrunks = computed(() => {
  const trunks = filterVoipTrunks(
    voipTrunks.value,
    textFilter.value,
    getProviderLabel,
    getCodecLabel,
  )

  return variant === 'admin'
    ? sortRows(
        trunks,
        sortKey.value,
        sortDescending.value,
        {
          name: byText((trunk: Trunk) => trunk.name),
          provider: byText(getProviderLabel),
          phoneNumber: byText((trunk: Trunk) => trunk.phoneNumber),
        },
        'name',
      )
    : trunks
})

const { pageNum, pageSize, page } = useClientPagination(filteredTrunks)

const liveData = computed(() =>
  liveState.value.status === 'error' ? undefined : liveState.value.data,
)

const isLoaded = computed(() => !isLoading.value && trunksState.value.data !== undefined)

const isNoDataEmptyStateShown = computed(
  () => isLoaded.value && !loadError.value && voipTrunks.value.length === 0,
)

const emptyStateDescription = computed(() =>
  variant === 'admin' ? '' : t('trunks.voip.no_trunks_setup_description'),
)

const isNoMatchEmptyStateShown = computed(
  () =>
    isLoaded.value &&
    !loadError.value &&
    voipTrunks.value.length > 0 &&
    filteredTrunks.value.length === 0,
)

const isTableShown = computed(
  () => isLoading.value || (isLoaded.value && filteredTrunks.value.length > 0),
)

const isCreateActionShown = computed(() => !isNoDataEmptyStateShown.value && !readOnly.value)

const isUpdating = computed(
  () =>
    isLoaded.value &&
    (trunksAsyncStatus.value === 'loading' || liveAsyncStatus.value === 'loading'),
)

watch([textFilter, sortKey, sortDescending], () => {
  pageNum.value = 1
})

useViewState(
  variant === 'admin' ? 'voipTrunksTable' : undefined,
  {
    text: textField(textFilter),
    ...sortFields,
    ...paginationFields(pageNum, pageSize, () => filteredTrunks.value.length),
  },
  { ready: () => isLoaded.value },
)

function getProviderLabel(trunk: Trunk): string {
  switch (getTrunkManagement(trunk)) {
    case 'voice_agents':
      return t('trunks.voip.ai_agents')
    case 'other_technology':
      return trunk.technology.toUpperCase()
    default:
      return getProviderName(trunk, providersState.value.data ?? []) || trunk.sipServer
  }
}

function getProviderLabelParts(trunk: Trunk): string[] {
  return (getProviderLabel(trunk) || '-').split(/(?<=\.)/)
}

function getReadOnlyReason(trunk: Trunk): string {
  return getTrunkManagement(trunk) === 'voice_agents'
    ? t('trunks.voip.ai_agents_read_only')
    : t('trunks.voip.other_technology_read_only', {
        technology: trunk.technology.toUpperCase(),
      })
}

function getCodecLabels(trunk: Trunk): string[] {
  return trunk.codecs.map((codec, index) =>
    index < trunk.codecs.length - 1 ? `${getCodecLabel(codec)},` : getCodecLabel(codec),
  )
}

function retry() {
  refetchTrunks()
  refetchGateways()
}

function showCreateDrawer() {
  selectedTrunk.value = undefined
  isShownDrawer.value = true
}

function showEditDrawer(trunk: Trunk) {
  selectedTrunk.value = trunk
  isShownDrawer.value = true
}

function showDeleteModal(trunk: Trunk) {
  selectedTrunk.value = trunk
  isShownDeleteModal.value = true
}

function showCallModal(trunk: Trunk) {
  selectedTrunk.value = trunk
  isShownCallModal.value = true
}

const callLines = computed(() =>
  currentTrunk.value ? getCallableLines(getTrunkCallLines(currentTrunk.value)) : [],
)

function getCallUnavailableReason(trunk: Trunk): string {
  if (variant !== 'admin') {
    return ''
  }
  if (!canCallTrunks.value) {
    return t('trunks.call.not_allowed')
  }
  return trunk.disabled ? t('trunks.call.trunk_disabled') : ''
}

function getKebabMenuItems(trunk: Trunk): NeDropdownItem[] {
  return [
    ...(variant === 'admin'
      ? [
          {
            id: 'callThroughTrunk',
            label: t('trunks.call.title'),
            icon: faPhone,
            disabled: getCallUnavailableReason(trunk) !== '',
            action: () => showCallModal(trunk),
          },
          { id: 'divider-call' },
        ]
      : []),
    {
      id: 'deleteTrunk',
      label: t('common.delete'),
      icon: faTrash,
      danger: true,
      action: () => showDeleteModal(trunk),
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
      <p class="text-tertiary-neutral max-w-2xl">{{ t('trunks.voip.description') }}</p>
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
        {{ t('trunks.voip.add_voip_trunk') }}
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
            :aria-label="t('trunks.voip.filter_trunks')"
            :clear-search-label="t('ne_text_input.clear_search')"
            class="max-w-48 sm:max-w-sm"
            @blur="textFilter = textFilter.trim()"
          />
          <NeSortDropdown
            v-if="variant === 'admin'"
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
        </div>
      </div>
      <LoadError
        v-if="loadError"
        :error="loadError"
        :title="t('trunks.voip.cannot_load_trunks')"
        @retry="retry"
      />
      <NeInlineNotification
        v-if="showsLiveStatus && isLoaded && voipTrunks.length > 0 && liveState.status === 'error'"
        kind="warning"
        :title="t('trunks.cannot_load_live_status')"
        :description="describeError(liveState.error)"
      />
      <NeInlineNotification
        v-if="isLoaded && gatewaysState.status === 'error'"
        kind="warning"
        :title="t('trunks.voip.cannot_load_gateways')"
        :description="describeError(gatewaysState.error)"
        :primary-button-label="t('common.retry')"
        @primary-click="refetchGateways()"
      />
      <NeEmptyState
        v-if="isNoDataEmptyStateShown"
        :title="t('trunks.voip.no_trunks')"
        :description="emptyStateDescription"
        :icon="faNetworkWired"
        :class="variant === 'admin' ? 'bg-elevation-0' : 'elevation-2'"
      >
        <div v-if="variant === 'admin'" class="text-tertiary-neutral -mt-4 mb-5 text-center">
          <p>{{ t('trunks.voip.empty_description_line_1') }}</p>
          <p>{{ t('trunks.voip.empty_description_line_2') }}</p>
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
            {{ t('trunks.voip.add_voip_trunk') }}
          </NeButton>
        </div>
      </NeEmptyState>
      <NeEmptyState
        v-else-if="isNoMatchEmptyStateShown"
        :title="t('trunks.voip.no_trunks_found')"
        :description="t('common.try_different_words')"
        :icon="faMagnifyingGlass"
        :class="variant === 'admin' ? 'bg-elevation-0' : 'elevation-2'"
      >
        <NeButton kind="tertiary" size="lg" @click="textFilter = ''">
          {{ t('common.clear_filter') }}
        </NeButton>
      </NeEmptyState>
      <UpdatingTableContainer v-if="isTableShown" :updating="variant === 'admin' && isUpdating">
        <NeTable
          ref="voipTable"
          :aria-label="t('trunks.voip_trunks')"
          card-breakpoint="xl"
          :loading="isLoading"
          :skeleton-columns="showsLiveStatus ? 6 : 4"
          :skeleton-rows="3"
          :sort-key="variant === 'admin' ? sortKey : undefined"
          :sort-descending="sortDescending"
        >
          <NeTableHead>
            <NeTableHeadCell :sortable="variant === 'admin'" column-key="name" @sort="onSort">
              {{ t('trunks.trunk') }}
            </NeTableHeadCell>
            <NeTableHeadCell :sortable="variant === 'admin'" column-key="provider" @sort="onSort">
              {{ t('trunks.voip.provider') }}
            </NeTableHeadCell>
            <NeTableHeadCell
              :sortable="variant === 'admin'"
              column-key="phoneNumber"
              @sort="onSort"
            >
              {{ t('trunks.voip.phone_number') }}
            </NeTableHeadCell>
            <NeTableHeadCell v-if="!compactTable">{{ t('trunks.voip.codecs') }}</NeTableHeadCell>
            <template v-if="showsLiveStatus">
              <NeTableHeadCell>{{ t('trunks.voip.provider_status') }}</NeTableHeadCell>
              <NeTableHeadCell>{{ t('trunks.voip.sip_registration') }}</NeTableHeadCell>
            </template>
            <NeTableHeadCell>
              <span class="sr-only">{{ t('common.actions') }}</span>
            </NeTableHeadCell>
          </NeTableHead>
          <NeTableBody>
            <NeTableRow v-for="item in page" :key="item.id">
              <NeTableCell :data-label="t('trunks.trunk')">
                <div class="flex flex-wrap items-center gap-2">
                  <span :class="[compactTable ? 'min-w-24' : 'min-w-32', 'wrap-anywhere']">{{
                    item.name
                  }}</span>
                  <EnabledStatus v-if="item.disabled" :enabled="false" />
                </div>
              </NeTableCell>
              <NeTableCell :data-label="t('trunks.voip.provider')">
                <span class="break-words">
                  <template v-for="(part, index) in getProviderLabelParts(item)" :key="index"
                    >{{ part }}<wbr
                  /></template>
                </span>
              </NeTableCell>
              <NeTableCell :data-label="t('trunks.voip.phone_number')">
                <span class="break-words">{{ item.phoneNumber || '-' }}</span>
              </NeTableCell>
              <NeTableCell v-if="!compactTable" :data-label="t('trunks.voip.codecs')">
                <span v-if="item.codecs.length" data-testid="codecs">
                  <template v-for="(label, index) in getCodecLabels(item)" :key="index">
                    <span class="whitespace-nowrap">{{ label }}</span
                    >{{ ' ' }}
                  </template>
                </span>
                <template v-else>-</template>
              </NeTableCell>
              <template v-if="showsLiveStatus">
                <NeTableCell :data-label="t('trunks.voip.provider_status')">
                  <TrunkStatusIndicator
                    :status="
                      item.disabled ? 'disabled' : getTrunkProviderStatus(item.name, liveData)
                    "
                  />
                </NeTableCell>
                <NeTableCell :data-label="t('trunks.voip.sip_registration')">
                  <TrunkStatusIndicator
                    :status="
                      item.disabled ? 'disabled' : getTrunkRegistrationStatus(item.name, liveData)
                    "
                  />
                </NeTableCell>
              </template>
              <NeTableCell :data-label="t('common.actions')">
                <div
                  v-if="getTrunkManagement(item) === 'voice_agents' && agentsAvailable"
                  class="-ml-2.5 flex 2xl:ml-0 2xl:justify-end"
                >
                  <NeButton kind="tertiary" class="whitespace-nowrap" @click="goToAgentTrunks">
                    <template #prefix>
                      <FontAwesomeIcon :icon="faArrowRight" class="h-4 w-4" aria-hidden="true" />
                    </template>
                    {{ t('trunks.voip.go_to_voice_agents') }}
                    <span class="sr-only">{{ item.name }}</span>
                  </NeButton>
                </div>
                <div
                  v-else-if="getTrunkManagement(item) !== 'editable'"
                  class="flex 2xl:justify-end"
                >
                  <NeTooltip>
                    <template #trigger>
                      <span
                        tabindex="0"
                        class="text-secondary-neutral flex items-center gap-2 rounded-sm"
                      >
                        <FontAwesomeIcon :icon="faLock" class="size-4" aria-hidden="true" />
                        {{ t('trunks.voip.read_only') }}
                        <span class="sr-only">{{ getReadOnlyReason(item) }}</span>
                      </span>
                    </template>
                    <template #content>{{ getReadOnlyReason(item) }}</template>
                  </NeTooltip>
                </div>
                <div v-else-if="readOnly" class="-ml-2.5 flex 2xl:ml-0 2xl:justify-end">
                  <NeButton kind="tertiary" @click="showEditDrawer(item)">
                    <template #prefix>
                      <FontAwesomeIcon :icon="faEye" class="h-4 w-4" aria-hidden="true" />
                    </template>
                    {{ t('common.details') }}
                    <span class="sr-only">{{ item.name }}</span>
                  </NeButton>
                </div>
                <div v-else class="-ml-2.5 flex gap-2 2xl:ml-0 2xl:justify-end">
                  <NeButton kind="tertiary" @click="showEditDrawer(item)">
                    <template #prefix>
                      <FontAwesomeIcon :icon="faPenToSquare" class="h-4 w-4" aria-hidden="true" />
                    </template>
                    {{ t('common.edit') }}
                    <span class="sr-only">{{ item.name }}</span>
                  </NeButton>
                  <NeDropdown
                    :items="getKebabMenuItems(item)"
                    :align-to-right="true"
                    :open-menu-aria-label="t('trunks.open_trunk_menu', { name: item.name })"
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
              :total-rows="filteredTrunks.length"
            />
          </template>
        </NeTable>
      </UpdatingTableContainer>
    </div>
    <CreateOrEditVoipTrunkDrawer
      :is-shown="isShownDrawer"
      :trunk="currentTrunk"
      :existing-names="existingNames"
      :read-only="readOnly"
      @close="isShownDrawer = false"
    />
    <DeleteVoipTrunkModal
      :visible="isShownDeleteModal"
      :trunk="currentTrunk"
      @close="isShownDeleteModal = false"
    />
    <CallThroughTrunkModal
      :visible="isShownCallModal"
      :name="currentTrunk?.name ?? ''"
      :lines="callLines"
      @close="isShownCallModal = false"
    />
  </div>
</template>
