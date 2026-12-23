<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NeButton,
  NeDropdown,
  NeEmptyState,
  NeInlineNotification,
  NeSortDropdown,
  NeTable,
  NeTableBody,
  NeTableCell,
  NeTableHead,
  NeTableHeadCell,
  NeTableRow,
  NeTextInput,
  type NeDropdownItem,
  type SortEvent,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faArrowUpRightFromSquare,
  faCirclePlus,
  faEarthAmericas,
  faFlag,
  faMagnifyingGlass,
  faMobile,
  faPenToSquare,
  faPhoneFlip,
  faRoute,
  faStar,
  faTriangleExclamation,
  type IconDefinition,
} from '@fortawesome/free-solid-svg-icons'
import LoadError from '@/components/common/LoadError.vue'
import TablePaginator from '@/components/common/TablePaginator.vue'
import CreateDefaultOutboundRoutesModal from './CreateDefaultOutboundRoutesModal.vue'
import EditOutboundRouteDrawer from './EditOutboundRouteDrawer.vue'
import RouteTrunkBadge from './RouteTrunkBadge.vue'
import { useOutboundRouteLabels } from '@/composables/useOutboundRouteLabels'
import { useOutboundRoutes } from '@/queries/routes/outbound'
import { usePermissions, useSectionReadOnly } from '@/queries/permissions/me'
import { useTrunks } from '@/queries/trunks/trunks'
import { getTrunkLabelById } from '@/lib/trunks/providers'
import { getTrunkManagement, isGatewayTrunkName } from '@/lib/trunks/trunks'
import {
  filterOutboundRoutes,
  getOutboundRouteAdvancedUrl,
  getRouteTrunkState,
  hasActiveTrunk,
  OUTBOUND_ROUTE_SORT_KEYS,
  refreshFreepbxSession,
  sortOutboundRoutes,
  type OutboundRoute,
  type OutboundRouteKind,
  type OutboundRouteSortKey,
  type RouteTrunk,
} from '@/lib/routes/outbound'
import { DEFAULT_PAGE_SIZE, paginate } from '@/lib/common'
import * as v from 'valibot'
import { paginationFields, textField, useViewState, valueField } from '@/composables/useViewState'
import UpdatingTableContainer from '@/components/common/UpdatingTableContainer.vue'

const DEFAULT_SORT_KEY: OutboundRouteSortKey = 'position'

const ROUTE_ICONS: Record<OutboundRouteKind, IconDefinition> = {
  national: faFlag,
  cellphone: faMobile,
  international: faEarthAmericas,
  toll: faPhoneFlip,
}

const {
  showFilters = true,
  busy = false,
  variant = 'admin',
} = defineProps<{
  showFilters?: boolean
  busy?: boolean
  variant?: 'admin' | 'setup'
}>()

const { t } = useI18n()
const { state, asyncStatus, refetch } = useOutboundRoutes()
const { hasFreepbxAccess } = usePermissions()
const readOnly = useSectionReadOnly('routes')
const { getRouteTitleAmong, getRouteDescription } = useOutboundRouteLabels()
const { state: trunksState } = useTrunks()

const textFilter = ref('')
const sortKey = ref<string | undefined>(DEFAULT_SORT_KEY)
const sortDescending = ref(false)
const pageNum = ref(1)
const pageSize = ref(DEFAULT_PAGE_SIZE)
const currentRoute = ref<OutboundRoute | undefined>()
const isShownEditRouteDrawer = ref(false)
const isShownCreateDefaultRoutesModal = ref(false)

const sortOptions = computed(() => [
  { id: 'position', label: t('routes.sort_position') },
  { id: 'name', label: t('routes.sort_name') },
])

function onSort(event: SortEvent) {
  sortKey.value = event.key
  sortDescending.value = event.descending
}

const routes = computed(() => state.value.data ?? [])

function getRouteTitle(route: OutboundRoute): string {
  return getRouteTitleAmong(route, routes.value)
}

function getTrunkState(trunk: RouteTrunk) {
  return getRouteTrunkState(
    trunk.id,
    trunksState.value.status === 'success' ? trunksState.value.data : undefined,
  )
}

function isWithoutActiveTrunks(route: OutboundRoute): boolean {
  return !hasActiveTrunk(
    route.trunks,
    trunksState.value.status === 'success' ? trunksState.value.data : undefined,
  )
}

function getTrunkLabel(trunk: RouteTrunk): string {
  return getTrunkLabelById(trunk.id, trunk.name, trunksState.value.data ?? [])
}

const loading = computed(() => busy || state.value.status === 'pending')

const isNoTrunksNotificationShown = computed(
  () =>
    variant === 'setup' &&
    trunksState.value.status === 'success' &&
    trunksState.value.data.every(
      (trunk) => getTrunkManagement(trunk) === 'voice_agents' || isGatewayTrunkName(trunk.name),
    ),
)

const filteredRoutes = computed(() => {
  const activeSortKey =
    OUTBOUND_ROUTE_SORT_KEYS.find((key) => key === sortKey.value) ?? DEFAULT_SORT_KEY

  return sortOutboundRoutes(
    filterOutboundRoutes(routes.value, textFilter.value, (route) => [
      getRouteTitle(route),
      getRouteDescription(route),
    ]),
    activeSortKey,
    sortDescending.value,
    getRouteTitle,
  )
})

const routesPage = computed(() => paginate(filteredRoutes.value, pageNum.value, pageSize.value))

useViewState(
  variant === 'admin' ? 'outboundRoutesTable' : undefined,
  {
    text: textField(textFilter),
    sortKey: valueField(sortKey, v.picklist(OUTBOUND_ROUTE_SORT_KEYS)),
    sortDescending: valueField(sortDescending, v.boolean()),
    ...paginationFields(pageNum, pageSize, () => filteredRoutes.value.length),
  },
  { ready: () => state.value.data !== undefined },
)

const isNoDataEmptyStateShown = computed(
  () => !loading.value && state.value.status === 'success' && routes.value.length === 0,
)

const isNoMatchEmptyStateShown = computed(
  () =>
    !loading.value &&
    state.value.status === 'success' &&
    routes.value.length > 0 &&
    filteredRoutes.value.length === 0,
)

const isUpdating = computed(
  () => !loading.value && state.value.status === 'success' && asyncStatus.value === 'loading',
)

const isTableShown = computed(
  () => loading.value || (state.value.data !== undefined && filteredRoutes.value.length > 0),
)

watch([textFilter, sortKey, sortDescending, pageSize], () => {
  pageNum.value = 1
})

watch(
  () => filteredRoutes.value.length,
  (total) => {
    if ((pageNum.value - 1) * pageSize.value >= total) {
      pageNum.value = Math.max(1, Math.ceil(total / pageSize.value))
    }
  },
)

onMounted(() => {
  if (hasFreepbxAccess.value) {
    refreshFreepbxSession()
  }
})

function showEditRouteDrawer(route: OutboundRoute) {
  currentRoute.value = route
  isShownEditRouteDrawer.value = true
}

function getKebabMenuItems(route: OutboundRoute): NeDropdownItem[] {
  return [
    {
      id: 'routeAdvancedSettings',
      label: t('routes.route_advanced_settings'),
      icon: faArrowUpRightFromSquare,
      action: () => window.open(getOutboundRouteAdvancedUrl(route), '_blank', 'noopener'),
    },
  ]
}
</script>

<template>
  <div class="flex flex-col gap-6">
    <div v-if="showFilters && !isNoDataEmptyStateShown" class="flex flex-wrap items-center gap-4">
      <NeTextInput
        v-model="textFilter"
        is-search
        :placeholder="t('routes.filter_routes')"
        :aria-label="t('routes.filter_routes')"
        :clear-search-label="t('ne_text_input.clear_search')"
        class="max-w-48 sm:max-w-sm"
        @blur="textFilter = textFilter.trim()"
      />
      <NeSortDropdown
        v-model:sort-key="sortKey"
        v-model:sort-descending="sortDescending"
        :label="t('sort.sort')"
        :options="sortOptions"
        :open-menu-aria-label="t('sort.open_sort_menu')"
        :sort-by-label="t('sort.sort_by')"
        :sort-direction-label="t('sort.sort_direction')"
        :ascending-label="t('sort.ascending')"
        :descending-label="t('sort.descending')"
      />
    </div>
    <LoadError
      v-if="state.status === 'error' && !busy"
      :error="state.error"
      :title="t('routes.cannot_load_outbound_routes')"
      @retry="refetch()"
    />
    <NeInlineNotification
      v-if="isNoTrunksNotificationShown"
      kind="info"
      :title="t('trunks.voip.no_trunks')"
      :description="t('setup.outbound_routes.no_voip_trunks_description')"
    />
    <NeEmptyState
      v-if="isNoDataEmptyStateShown"
      :title="t('routes.no_outbound_routes')"
      :description="t('routes.no_outbound_routes_description')"
      :icon="faRoute"
      class="bg-elevation-0"
    >
      <NeButton
        v-if="!readOnly"
        :kind="variant === 'admin' ? 'primary' : 'secondary'"
        :size="variant === 'admin' ? 'lg' : 'md'"
        @click="isShownCreateDefaultRoutesModal = true"
      >
        <template #prefix>
          <FontAwesomeIcon :icon="faCirclePlus" class="h-4 w-4" aria-hidden="true" />
        </template>
        {{ t('routes.create_default_routes') }}
      </NeButton>
    </NeEmptyState>
    <NeEmptyState
      v-else-if="isNoMatchEmptyStateShown"
      :title="t('routes.no_routes_found')"
      :description="t('common.try_different_words')"
      :icon="faMagnifyingGlass"
      class="bg-elevation-0"
    >
      <NeButton kind="tertiary" size="lg" @click="textFilter = ''">
        {{ t('common.clear_filter') }}
      </NeButton>
    </NeEmptyState>
    <UpdatingTableContainer v-if="isTableShown" :updating="isUpdating">
      <NeTable
        :aria-label="t('routes.outbound_routes')"
        card-breakpoint="lg"
        :loading="loading"
        :skeleton-columns="readOnly ? 2 : 3"
        :skeleton-rows="4"
        :sort-key="sortKey"
        :sort-descending="sortDescending"
      >
        <NeTableHead>
          <NeTableHeadCell sortable column-key="name" @sort="onSort">
            {{ t('routes.route') }}
          </NeTableHeadCell>
          <NeTableHeadCell>{{ t('routes.trunk_priority') }}</NeTableHeadCell>
          <NeTableHeadCell v-if="!readOnly">
            <span class="sr-only">{{ t('common.actions') }}</span>
          </NeTableHeadCell>
        </NeTableHead>
        <NeTableBody>
          <NeTableRow v-for="item in routesPage" :key="item.id">
            <NeTableCell :data-label="t('routes.route')">
              <div class="flex items-center gap-2">
                <span
                  class="bg-secondary-neutral text-primary-inverted-neutral flex size-8 shrink-0 items-center justify-center rounded-full"
                >
                  <FontAwesomeIcon
                    :icon="item.kind ? ROUTE_ICONS[item.kind] : faStar"
                    class="h-4 w-4"
                    aria-hidden="true"
                  />
                </span>
                <div class="flex min-w-0 flex-col">
                  <span class="text-secondary-neutral wrap-anywhere">{{
                    getRouteTitle(item)
                  }}</span>
                  <span class="text-secondary-neutral wrap-anywhere">{{
                    getRouteDescription(item)
                  }}</span>
                </div>
              </div>
            </NeTableCell>
            <NeTableCell :data-label="t('routes.trunk_priority')">
              <div class="flex flex-col gap-1">
                <span v-if="isNoTrunksNotificationShown && !item.trunks.length">-</span>
                <ol v-else-if="item.trunks.length" class="list-outside list-decimal pl-5">
                  <li v-for="trunk in item.trunks" :key="trunk.id" class="wrap-anywhere">
                    {{ getTrunkLabel(trunk) }}
                    <RouteTrunkBadge :state="getTrunkState(trunk)" class="ml-1" />
                  </li>
                </ol>
                <span
                  v-if="!isNoTrunksNotificationShown && isWithoutActiveTrunks(item)"
                  class="inline-flex items-center gap-2 text-amber-700 dark:text-amber-500"
                >
                  <FontAwesomeIcon
                    :icon="faTriangleExclamation"
                    class="size-4 shrink-0"
                    aria-hidden="true"
                  />
                  {{
                    item.trunks.length
                      ? t('routes.no_enabled_trunks_warning')
                      : t('routes.no_trunks_warning')
                  }}
                </span>
              </div>
            </NeTableCell>
            <NeTableCell v-if="!readOnly" :data-label="t('common.actions')">
              <div class="-ml-2.5 flex gap-2 lg:ml-0 lg:justify-end">
                <NeButton
                  kind="tertiary"
                  :disabled="isNoTrunksNotificationShown"
                  @click="showEditRouteDrawer(item)"
                >
                  <template #prefix>
                    <FontAwesomeIcon :icon="faPenToSquare" class="h-4 w-4" aria-hidden="true" />
                  </template>
                  {{ t('common.edit') }}
                  <span class="sr-only">{{ getRouteTitle(item) }}</span>
                </NeButton>
                <NeDropdown
                  v-if="variant === 'admin' && hasFreepbxAccess"
                  :items="getKebabMenuItems(item)"
                  :align-to-right="true"
                  :open-menu-aria-label="t('routes.open_route_menu', { name: getRouteTitle(item) })"
                />
              </div>
            </NeTableCell>
          </NeTableRow>
        </NeTableBody>
        <template #paginator>
          <TablePaginator
            v-model:page-num="pageNum"
            v-model:page-size="pageSize"
            :total-rows="filteredRoutes.length"
          />
        </template>
      </NeTable>
    </UpdatingTableContainer>
    <EditOutboundRouteDrawer
      :is-shown="isShownEditRouteDrawer"
      :route="currentRoute"
      @close="isShownEditRouteDrawer = false"
    />
    <CreateDefaultOutboundRoutesModal
      :visible="isShownCreateDefaultRoutesModal"
      @close="isShownCreateDefaultRoutesModal = false"
    />
  </div>
</template>
