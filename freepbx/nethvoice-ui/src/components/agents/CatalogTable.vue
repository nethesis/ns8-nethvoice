<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NeButton,
  NeDropdownFilterV2,
  NeTable,
  NeTableBody,
  NeTableCell,
  NeTableHead,
  NeTableHeadCell,
  NeTableRow,
  NeTextInput,
  type NeDropdownFilterV2Option,
} from '@nethesis/vue-components'
import { faMagnifyingGlass } from '@fortawesome/free-solid-svg-icons'
import AppEmptyState from '@/components/agents/AppEmptyState.vue'
import TablePaginator from '@/components/common/TablePaginator.vue'
import UpdatingTableContainer from '@/components/common/UpdatingTableContainer.vue'
import { PAGE_SIZES } from '@/lib/common'
import { useClientPagination } from '@/composables/useClientPagination'
import {
  optionsField,
  paginationFields,
  textField,
  useViewState,
  type ViewStateField,
} from '@/composables/useViewState'
import type { JsonObject } from '@/lib/agents/types'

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
  columns: { key: string; label: string; nowrap?: boolean }[]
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

const { pageNum, pageSize, page } = useClientPagination(filtered)

const hasFilters = computed(
  () => !!search.value || Object.values(selected.value).some((value) => value.length > 0),
)

function reset() {
  search.value = ''
  selected.value = Object.fromEntries(filters.map((filter) => [filter.key, []]))
}

watch(
  [search, selected],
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
      >
        <NeTableHead>
          <NeTableHeadCell v-for="column in columns" :key="column.key" class="whitespace-nowrap">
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
        <template v-if="filtered.length > PAGE_SIZES[0]" #paginator>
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
