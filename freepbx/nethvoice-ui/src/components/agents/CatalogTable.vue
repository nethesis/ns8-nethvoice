<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import * as v from 'valibot'
import { useI18n } from 'vue-i18n'
import {
  NeButton,
  NeDropdownFilterV2,
  NeSortDropdown,
  NeTable,
  NeTableBody,
  NeTableCell,
  NeTableHead,
  NeTableHeadCell,
  NeTableRow,
  NeTextInput,
  type NeDropdownFilterV2Option,
  type SortEvent,
} from '@nethesis/vue-components'
import { faMagnifyingGlass } from '@fortawesome/free-solid-svg-icons'
import AppEmptyState from '@/components/agents/AppEmptyState.vue'
import TablePaginator from '@/components/common/TablePaginator.vue'
import UpdatingTableContainer from '@/components/common/UpdatingTableContainer.vue'
import { useClientPagination } from '@/composables/useClientPagination'
import {
  optionsField,
  paginationFields,
  textField,
  useViewState,
  valueField,
  type ViewStateField,
} from '@/composables/useViewState'
import type { JsonObject } from '@/lib/agents/types'
import { compareNatural } from '@/lib/common'

type Filter = { key: string; label: string; options: NeDropdownFilterV2Option[] }

const {
  rows,
  columns,
  rowKey,
  loading = false,
  updating = false,
  searchKeys = undefined,
  filters = [],
  searchPlaceholder = '',
  ariaLabel = '',
  emptyTitle = '',
  viewStateId = undefined,
} = defineProps<{
  rows: JsonObject[]
  columns: {
    key: string
    label: string
    nowrap?: boolean
    sortable?: boolean
    headerSort?: boolean
  }[]
  rowKey: string
  loading?: boolean
  updating?: boolean
  searchKeys?: string[]
  filters?: Filter[]
  searchPlaceholder?: string
  ariaLabel?: string
  emptyTitle?: string
  viewStateId?: string
}>()

const { t } = useI18n()
const search = ref('')
const selected = ref<Record<string, NeDropdownFilterV2Option[]>>(
  Object.fromEntries(filters.map((filter) => [filter.key, []])),
)

const filtered = computed(() => {
  const term = search.value.trim().toLocaleLowerCase()

  return rows.filter(
    (row) =>
      filters.every(
        (filter) =>
          !selected.value[filter.key]?.length ||
          selected.value[filter.key]?.some((option) => option.id === String(row[filter.key] ?? '')),
      ) &&
      (searchKeys ?? ['name', rowKey]).some((key) =>
        String(row[key] ?? '')
          .toLocaleLowerCase()
          .includes(term),
      ),
  )
})

const sortableColumns = computed(() => columns.filter((column) => column.sortable))
const sortKey = ref<string | undefined>()
const sortDescending = ref(false)

const sortOptions = computed(() =>
  sortableColumns.value.map((column) => ({ id: column.key, label: column.label })),
)

function setSortKey(key: string | undefined) {
  sortKey.value = sortableColumns.value.find((column) => column.key === key)?.key
}

function setSortDescending(descending: boolean | undefined) {
  sortDescending.value = descending ?? false
}

function onSort(event: SortEvent) {
  setSortKey(event.key)
  sortDescending.value = event.descending
}

const sorted = computed(() => {
  const direction = sortDescending.value ? -1 : 1
  const key = sortKey.value

  if (key === undefined) {
    return filtered.value
  }
  return [...filtered.value].sort(
    (a, b) =>
      (compareNatural(String(a[key] ?? ''), String(b[key] ?? '')) ||
        compareNatural(String(a[rowKey] ?? ''), String(b[rowKey] ?? ''))) * direction,
  )
})

const { pageNum, pageSize, page } = useClientPagination(sorted)

const hasFilters = computed(
  () =>
    !!search.value ||
    Object.values(selected.value).some((value) => value.length > 0) ||
    sortKey.value !== undefined ||
    sortDescending.value,
)

function reset() {
  search.value = ''
  selected.value = Object.fromEntries(filters.map((filter) => [filter.key, []]))
  sortKey.value = undefined
  sortDescending.value = false
}

watch(
  [search, selected, sortKey, sortDescending],
  () => {
    pageNum.value = 1
  },
  { deep: true },
)

const filterRefs = Object.fromEntries(
  filters.map((filter) => [
    `filter_${filter.key}`,
    optionsField(
      computed({
        get: () => selected.value[filter.key] ?? [],
        set: (value) => {
          selected.value = { ...selected.value, [filter.key]: value }
        },
      }),
      () => filters.find((item) => item.key === filter.key)?.options ?? [],
    ),
  ]),
) as Record<string, ViewStateField>

useViewState(
  viewStateId,
  {
    text: textField(search),
    ...filterRefs,
    sortKey: valueField(
      sortKey,
      v.optional(
        v.pipe(
          v.string(),
          v.check((key) => sortableColumns.value.some((column) => column.key === key)),
        ),
      ),
    ),
    sortDescending: valueField(sortDescending, v.boolean()),
    ...paginationFields(pageNum, pageSize, () => filtered.value.length),
  },
  { ready: () => !loading },
)
</script>

<template>
  <slot v-if="!loading && !rows.length" name="empty" />
  <div v-else class="flex flex-col gap-6">
    <div class="flex flex-wrap items-center gap-4">
      <NeTextInput
        v-model="search"
        is-search
        :placeholder="searchPlaceholder"
        :aria-label="searchPlaceholder"
        :clear-search-label="t('ne_text_input.clear_search')"
        class="max-w-48 sm:max-w-sm"
        @blur="search = search.trim()"
      />
      <NeDropdownFilterV2
        v-for="filter in filters"
        :key="filter.key"
        :model-value="selected[filter.key] ?? []"
        :options="filter.options"
        kind="checkbox"
        :label="filter.label"
        :clear-filter-label="t('ne_dropdown_filter.clear_selection')"
        :open-menu-aria-label="t('ne_dropdown_filter.open_filter')"
        :no-options-label="t('ne_dropdown_filter.no_options')"
        :more-options-hidden-label="t('ne_dropdown_filter.more_options_hidden')"
        :clear-search-label="t('ne_dropdown_filter.clear_search')"
        @update:model-value="selected = { ...selected, [filter.key]: $event }"
      />
      <NeSortDropdown
        v-if="sortOptions.length"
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
      <NeButton kind="tertiary" :disabled="!hasFilters" @click="reset">
        {{ t('common.reset_filters') }}
      </NeButton>
    </div>
    <AppEmptyState
      v-if="!loading && !filtered.length"
      :title="emptyTitle"
      :description="t('common.try_changing_search_filters')"
      :icon="faMagnifyingGlass"
    >
      <NeButton kind="tertiary" @click="reset">{{ t('common.reset_filters') }}</NeButton>
    </AppEmptyState>
    <UpdatingTableContainer v-else :updating="updating">
      <NeTable
        :aria-label="ariaLabel"
        :loading="loading"
        :skeleton-columns="columns.length"
        :skeleton-rows="4"
        card-breakpoint="xl"
        :sort-key="sortOptions.length ? sortKey : undefined"
        :sort-descending="sortDescending"
      >
        <NeTableHead>
          <NeTableHeadCell
            v-for="column in columns"
            :key="column.key"
            :sortable="column.sortable && column.headerSort !== false"
            :column-key="column.key"
            @sort="onSort"
          >
            <span v-if="column.label">{{ column.label }}</span>
            <span v-else class="sr-only">{{ t('common.actions') }}</span>
          </NeTableHeadCell>
        </NeTableHead>
        <NeTableBody>
          <NeTableRow v-for="row in page" :key="String(row[rowKey])">
            <NeTableCell
              v-for="column in columns"
              :key="column.key"
              :data-label="column.label || t('common.actions')"
              :class="column.nowrap ? 'xl:whitespace-nowrap' : ''"
            >
              <slot :name="column.key" :row="row">{{ row[column.key] }}</slot>
            </NeTableCell>
          </NeTableRow>
        </NeTableBody>
        <template #paginator>
          <TablePaginator
            v-model:page-num="pageNum"
            v-model:page-size="pageSize"
            :total-rows="filtered.length"
          />
        </template>
      </NeTable>
    </UpdatingTableContainer>
  </div>
</template>
