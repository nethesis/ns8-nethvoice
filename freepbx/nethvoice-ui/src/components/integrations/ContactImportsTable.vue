<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  formatDateTimeNoSeconds,
  NeButton,
  NeEmptyState,
  NeHeading,
  NeInlineNotification,
  NeTable,
  NeTableBody,
  NeTableCell,
  NeTableHead,
  NeSortDropdown,
  NeTableHeadCell,
  NeTableRow,
  NeTooltip,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCircleArrowUp, faCircleInfo, faClockRotateLeft } from '@fortawesome/free-solid-svg-icons'
import LoadError from '@/components/common/LoadError.vue'
import ImportContactsDrawer from './ImportContactsDrawer.vue'
import TablePaginator from '@/components/common/TablePaginator.vue'
import { useClientPagination } from '@/composables/useClientPagination'
import { paginationFields, useViewState } from '@/composables/useViewState'
import { byNumber, byText, sortRows, useTableSort } from '@/composables/useTableSort'
import { describeOwner, type PhonebookImport } from '@/lib/integrations/phonebookImports'
import { useImportOwners, usePhonebookImports } from '@/queries/integrations/phonebookSources'
import { useSectionReadOnly } from '@/queries/permissions/me'
import { describeError } from '@/stores/notifications'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import UpdatingTableContainer from '@/components/common/UpdatingTableContainer.vue'

const { t, locale } = useI18n()
const runtimeConfigStore = useRuntimeConfigStore()
const readOnly = useSectionReadOnly('integrations')
const { state, asyncStatus, refetch } = usePhonebookImports()
const { state: ownersState } = useImportOwners()

const isShownDrawer = ref(false)

const isUpdating = computed(
  () => state.value.status === 'success' && asyncStatus.value === 'loading',
)

const imports = computed(() => state.value.data ?? [])

const owners = computed(() => ownersState.value.data ?? [])

const PHONEBOOK_IMPORT_SORT_KEYS = ['date', 'owner', 'file', 'contacts'] as const

const { sortKey, sortDescending, setSortKey, setSortDescending, onSort, sortFields } = useTableSort(
  PHONEBOOK_IMPORT_SORT_KEYS,
  undefined,
)

const sortOptions = computed(() => [
  { id: 'date', label: t('integrations.phonebook.date') },
  { id: 'owner', label: t('integrations.phonebook.owner') },
  { id: 'file', label: t('integrations.phonebook.file') },
  { id: 'contacts', label: t('integrations.phonebook.contacts') },
])

const sortedImports = computed(() =>
  sortRows(
    imports.value,
    sortKey.value,
    sortDescending.value,
    {
      date: byNumber((item: PhonebookImport) => item.createdAt.getTime()),
      owner: byText((item: PhonebookImport) => describeOwner(item.owner, owners.value)),
      file: byText((item: PhonebookImport) => item.filename),
      contacts: byNumber((item: PhonebookImport) => item.imported),
    },
    'date',
  ),
)

const { pageNum, pageSize, page: importsPage } = useClientPagination(sortedImports)

useViewState(
  'contactImportsTable',
  {
    ...sortFields,
    ...paginationFields(pageNum, pageSize, () => imports.value.length),
  },
  { ready: () => state.value.data !== undefined },
)

const isEmpty = computed(() => state.value.status === 'success' && imports.value.length === 0)

const isTableShown = computed(() => state.value.status === 'pending' || imports.value.length > 0)

function describeVisibility(item: PhonebookImport): string {
  if (item.groups.length > 0) {
    return item.groups.join(', ')
  }
  return item.sharedWithNoGroup
    ? t('integrations.phonebook.no_group')
    : t('integrations.phonebook.everyone')
}
</script>

<template>
  <section aria-labelledby="contact-imports-heading">
    <div class="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2">
      <NeHeading id="contact-imports-heading" tag="h5">
        {{ t('integrations.phonebook.import_contacts') }}
      </NeHeading>
    </div>
    <div v-if="!isEmpty" class="mb-4 grid gap-x-4 gap-y-2 sm:grid-cols-[1fr_auto] sm:items-center">
      <p class="text-tertiary-neutral max-w-2xl">
        {{
          t('integrations.phonebook.imports_description', {
            cti: runtimeConfigStore.config.ctiProductName,
          })
        }}
      </p>
      <NeButton
        v-if="!readOnly"
        kind="secondary"
        size="lg"
        :disabled="state.status !== 'success'"
        class="mt-2 justify-self-start sm:mt-0"
        @click="isShownDrawer = true"
      >
        <template #prefix>
          <FontAwesomeIcon :icon="faCircleArrowUp" class="size-4" aria-hidden="true" />
        </template>
        {{ t('integrations.phonebook.import_contacts') }}
      </NeButton>
    </div>
    <div class="flex flex-col gap-6">
      <LoadError
        v-if="state.status === 'error'"
        :error="state.error"
        :title="t('integrations.phonebook.cannot_load_imports')"
        @retry="refetch()"
      />
      <NeEmptyState
        v-else-if="isEmpty"
        :title="t('integrations.phonebook.no_imports')"
        :description="
          t('integrations.phonebook.imports_description', {
            cti: runtimeConfigStore.config.ctiProductName,
          })
        "
        :icon="faClockRotateLeft"
        class="elevation-0"
      >
        <NeButton v-if="!readOnly" kind="secondary" size="lg" @click="isShownDrawer = true">
          <template #prefix>
            <FontAwesomeIcon :icon="faCircleArrowUp" class="size-4" aria-hidden="true" />
          </template>
          {{ t('integrations.phonebook.import_contacts') }}
        </NeButton>
      </NeEmptyState>
      <NeInlineNotification
        v-if="imports.length > 0 && ownersState.status === 'error'"
        kind="warning"
        :title="t('integrations.phonebook.cannot_load_owners')"
        :description="describeError(ownersState.error)"
      />
      <div v-if="isTableShown" class="flex">
        <NeSortDropdown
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
      <UpdatingTableContainer v-if="isTableShown" :updating="isUpdating">
        <NeTable
          :aria-label="t('integrations.phonebook.imported_contacts')"
          card-breakpoint="xl"
          :loading="state.status === 'pending'"
          :skeleton-columns="5"
          :skeleton-rows="3"
          :sort-key="sortKey"
          :sort-descending="sortDescending"
        >
          <NeTableHead>
            <NeTableHeadCell sortable column-key="date" @sort="onSort">
              {{ t('integrations.phonebook.date') }}
            </NeTableHeadCell>
            <NeTableHeadCell sortable column-key="owner" @sort="onSort">
              {{ t('integrations.phonebook.owner') }}
            </NeTableHeadCell>
            <NeTableHeadCell sortable column-key="file" @sort="onSort">
              {{ t('integrations.phonebook.file') }}
            </NeTableHeadCell>
            <NeTableHeadCell sortable column-key="contacts" @sort="onSort">
              {{ t('integrations.phonebook.contacts') }}
            </NeTableHeadCell>
            <NeTableHeadCell>{{ t('integrations.phonebook.visible_to') }}</NeTableHeadCell>
          </NeTableHead>
          <NeTableBody>
            <NeTableRow v-for="item in importsPage" :key="item.id">
              <NeTableCell :data-label="t('integrations.phonebook.date')">
                {{ formatDateTimeNoSeconds(item.createdAt, locale) }}
              </NeTableCell>
              <NeTableCell :data-label="t('integrations.phonebook.owner')">
                <span class="wrap-break-word">{{ describeOwner(item.owner, owners) }}</span>
              </NeTableCell>
              <NeTableCell :data-label="t('integrations.phonebook.file')">
                <span class="flex items-center gap-2">
                  <span class="wrap-anywhere">{{ item.filename || '-' }}</span>
                  <NeTooltip v-if="item.notImported > 0" trigger-event="focusin">
                    <template #trigger>
                      <button
                        type="button"
                        @mousedown="($event.currentTarget as HTMLElement).focus()"
                        class="focus:ring-primary-500 dark:focus:ring-primary-300 flex rounded-sm focus:ring-2 focus:outline-hidden"
                        :aria-label="
                          t(
                            'integrations.phonebook.rows_skipped',
                            { count: item.notImported },
                            item.notImported,
                          )
                        "
                      >
                        <FontAwesomeIcon
                          :icon="faCircleInfo"
                          class="text-secondary size-4"
                          aria-hidden="true"
                        />
                      </button>
                    </template>
                    <template #content>
                      {{
                        t(
                          'integrations.phonebook.rows_skipped_description',
                          { count: item.notImported },
                          item.notImported,
                        )
                      }}
                    </template>
                  </NeTooltip>
                </span>
              </NeTableCell>
              <NeTableCell :data-label="t('integrations.phonebook.contacts')">
                {{
                  t(
                    'integrations.phonebook.imported_count',
                    { count: item.imported },
                    item.imported,
                  )
                }}
              </NeTableCell>
              <NeTableCell :data-label="t('integrations.phonebook.visible_to')">
                <span class="wrap-break-word">{{ describeVisibility(item) }}</span>
              </NeTableCell>
            </NeTableRow>
          </NeTableBody>
          <template #paginator>
            <TablePaginator
              v-model:page-num="pageNum"
              v-model:page-size="pageSize"
              :total-rows="imports.length"
            />
          </template>
        </NeTable>
      </UpdatingTableContainer>
    </div>
    <ImportContactsDrawer
      v-if="!readOnly"
      :is-shown="isShownDrawer"
      @close="isShownDrawer = false"
    />
  </section>
</template>
