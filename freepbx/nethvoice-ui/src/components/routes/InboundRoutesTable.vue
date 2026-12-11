<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import {
  NeButton,
  NeDropdown,
  NeEmptyState,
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
  faEye,
  faMagnifyingGlass,
  faPenToSquare,
  faRoute,
  faTrash,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import LoadError from '@/components/common/LoadError.vue'
import TablePaginator from '@/components/common/TablePaginator.vue'
import DeleteInboundRouteModal from './DeleteInboundRouteModal.vue'
import { useInboundRouteLabels } from '@/composables/useInboundRouteLabels'
import { useInboundRoutes } from '@/queries/routes/inbound'
import { usePermissions, useSectionReadOnly } from '@/queries/permissions/me'
import {
  filterInboundRoutes,
  getVisualPlanLocation,
  INBOUND_ROUTE_SORT_KEYS,
  sortInboundRoutes,
  type InboundRoute,
  type InboundRouteSortKey,
  type InboundRoutesVariant,
} from '@/lib/routes/inbound'
import { DEFAULT_PAGE_SIZE, paginate } from '@/lib/common'
import * as v from 'valibot'
import { paginationFields, textField, useViewState, valueField } from '@/composables/useViewState'
import UpdatingTableContainer from '@/components/common/UpdatingTableContainer.vue'

const { variant = 'admin' } = defineProps<{ variant?: InboundRoutesVariant }>()

const DEFAULT_SORT_KEY: InboundRouteSortKey = 'name'

const { t } = useI18n()
const router = useRouter()
const { state, asyncStatus, refetch } = useInboundRoutes()
const { canWrite } = usePermissions()
const readOnly = useSectionReadOnly('routes')
const { getRouteName, getDisplayName, describeDestination, isInvalidDestination } =
  useInboundRouteLabels()

const textFilter = ref('')
const sortKey = ref<string | undefined>(DEFAULT_SORT_KEY)
const sortDescending = ref(false)
const pageNum = ref(1)
const pageSize = ref(DEFAULT_PAGE_SIZE)
const currentRoute = ref<InboundRoute | undefined>()
const isShownDeleteRouteModal = ref(false)

const sortOptions = computed(() => [
  { id: 'name', label: t('routes.name') },
  { id: 'number', label: t('routes.route') },
  { id: 'destination', label: t('routes.destination') },
])

function onSort(event: SortEvent) {
  sortKey.value = event.key
  sortDescending.value = event.descending
}

const routes = computed(() => state.value.data ?? [])

const filteredRoutes = computed(() => {
  const activeSortKey =
    INBOUND_ROUTE_SORT_KEYS.find((key) => key === sortKey.value) ?? DEFAULT_SORT_KEY

  return sortInboundRoutes(
    filterInboundRoutes(routes.value, textFilter.value, describeDestination),
    activeSortKey,
    sortDescending.value,
    describeDestination,
  )
})

const routesPage = computed(() => paginate(filteredRoutes.value, pageNum.value, pageSize.value))

useViewState(
  variant === 'admin' ? 'inboundRoutesTable' : undefined,
  {
    text: textField(textFilter),
    sortKey: valueField(sortKey, v.picklist(INBOUND_ROUTE_SORT_KEYS)),
    sortDescending: valueField(sortDescending, v.boolean()),
    ...paginationFields(pageNum, pageSize, () => filteredRoutes.value.length),
  },
  { ready: () => state.value.data !== undefined },
)

const isNoDataEmptyStateShown = computed(
  () => state.value.status === 'success' && routes.value.length === 0,
)

const isNoMatchEmptyStateShown = computed(
  () =>
    state.value.status === 'success' &&
    routes.value.length > 0 &&
    filteredRoutes.value.length === 0,
)

const isUpdating = computed(
  () => state.value.status === 'success' && asyncStatus.value === 'loading',
)

const isTableShown = computed(
  () =>
    state.value.status === 'pending' ||
    (state.value.data !== undefined && filteredRoutes.value.length > 0),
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

function editRoute(route: InboundRoute) {
  router.push(getVisualPlanLocation(route, variant))
}

function showDeleteRouteModal(route: InboundRoute) {
  currentRoute.value = route
  isShownDeleteRouteModal.value = true
}

function getKebabMenuItems(route: InboundRoute): NeDropdownItem[] {
  return [
    {
      id: 'deleteRoute',
      label: t('routes.delete_route'),
      icon: faTrash,
      danger: true,
      action: () => showDeleteRouteModal(route),
    },
  ]
}
</script>

<template>
  <div class="flex flex-col gap-6">
    <div v-if="!isNoDataEmptyStateShown" class="flex flex-wrap items-center gap-4">
      <NeTextInput
        v-model="textFilter"
        is-search
        :placeholder="t('routes.filter_routes')"
        :aria-label="t('routes.filter_routes')"
        :clear-search-label="t('ne_text_input.clear_search')"
        class="max-w-48 sm:max-w-sm"
        :disabled="state.status === 'pending'"
        @blur="textFilter = textFilter.trim()"
      />
      <NeSortDropdown
        v-model:sort-key="sortKey"
        v-model:sort-descending="sortDescending"
        :label="t('sort.sort')"
        :options="sortOptions"
        :disabled="state.status === 'pending'"
        :open-menu-aria-label="t('sort.open_sort_menu')"
        :sort-by-label="t('sort.sort_by')"
        :sort-direction-label="t('sort.sort_direction')"
        :ascending-label="t('sort.ascending')"
        :descending-label="t('sort.descending')"
      />
    </div>
    <LoadError
      v-if="state.status === 'error'"
      :error="state.error"
      :title="t('routes.cannot_load_inbound_routes')"
      @retry="refetch()"
    />
    <NeEmptyState
      v-if="isNoDataEmptyStateShown"
      :title="t('routes.no_inbound_routes')"
      :description="t('routes.no_inbound_routes_description')"
      :icon="faRoute"
      class="text-center"
    >
      <slot name="empty-state-action" />
    </NeEmptyState>
    <NeEmptyState
      v-else-if="isNoMatchEmptyStateShown"
      :title="t('routes.no_routes_found')"
      :description="t('routes.try_changing_filters')"
      :icon="faMagnifyingGlass"
      class="text-center"
    >
      <NeButton kind="tertiary" size="lg" @click="textFilter = ''">
        {{ t('common.clear_filter') }}
      </NeButton>
    </NeEmptyState>
    <UpdatingTableContainer v-if="isTableShown" :updating="isUpdating">
      <NeTable
        :aria-label="t('routes.inbound_routes')"
        card-breakpoint="lg"
        :loading="state.status === 'pending'"
        :skeleton-columns="4"
        :skeleton-rows="3"
        :sort-key="sortKey"
        :sort-descending="sortDescending"
      >
        <NeTableHead>
          <NeTableHeadCell sortable column-key="name" @sort="onSort">
            {{ t('routes.name') }}
          </NeTableHeadCell>
          <NeTableHeadCell sortable column-key="number" @sort="onSort">
            {{ t('routes.route') }}
          </NeTableHeadCell>
          <NeTableHeadCell sortable column-key="destination" @sort="onSort">
            {{ t('routes.destination') }}
          </NeTableHeadCell>
          <NeTableHeadCell>
            <span class="sr-only">{{ t('common.actions') }}</span>
          </NeTableHeadCell>
        </NeTableHead>
        <NeTableBody>
          <NeTableRow v-for="item in routesPage" :key="item.id">
            <NeTableCell :data-label="t('routes.name')">
              <span class="wrap-break-word">{{ item.description || '-' }}</span>
            </NeTableCell>
            <NeTableCell :data-label="t('routes.route')">
              <span class="wrap-break-word">{{ getRouteName(item) }}</span>
            </NeTableCell>
            <NeTableCell :data-label="t('routes.destination')">
              <span
                v-if="isInvalidDestination(item.destination)"
                class="inline-flex items-center gap-2 text-amber-700 dark:text-amber-500"
              >
                <FontAwesomeIcon
                  :icon="faTriangleExclamation"
                  class="size-4 shrink-0"
                  aria-hidden="true"
                />
                {{ t('routes.invalid_destination') }}
              </span>
              <span v-else class="wrap-break-word">{{
                describeDestination(item.destination) || '-'
              }}</span>
            </NeTableCell>
            <NeTableCell :data-label="t('common.actions')">
              <div class="-ml-2.5 flex gap-2 lg:ml-0 lg:justify-end">
                <NeButton v-if="canWrite('routes')" kind="tertiary" @click="editRoute(item)">
                  <template #prefix>
                    <FontAwesomeIcon :icon="faPenToSquare" class="h-4 w-4" aria-hidden="true" />
                  </template>
                  {{ t('common.edit') }}
                  <span class="sr-only">
                    {{ t('routes.edit_route_in_visual_plan', { name: getDisplayName(item) }) }}
                  </span>
                </NeButton>
                <NeButton v-else kind="tertiary" @click="editRoute(item)">
                  <template #prefix>
                    <FontAwesomeIcon :icon="faEye" class="h-4 w-4" aria-hidden="true" />
                  </template>
                  {{ t('common.details') }}
                  <span class="sr-only">
                    {{ t('routes.details_route_in_visual_plan', { name: getDisplayName(item) }) }}
                  </span>
                </NeButton>
                <NeDropdown
                  v-if="!readOnly"
                  :items="getKebabMenuItems(item)"
                  :align-to-right="true"
                  :open-menu-aria-label="
                    t('routes.open_route_menu', { name: getDisplayName(item) })
                  "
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
    <DeleteInboundRouteModal
      :visible="isShownDeleteRouteModal"
      :route="currentRoute"
      @close="isShownDeleteRouteModal = false"
    />
  </div>
</template>
