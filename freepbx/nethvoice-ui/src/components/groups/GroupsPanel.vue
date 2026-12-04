<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faCirclePlus,
  faMagnifyingGlass,
  faPenToSquare,
  faTrash,
  faUsers,
} from '@fortawesome/free-solid-svg-icons'
import {
  NeBadgeV2,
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
  NeTooltip,
  type NeDropdownItem,
} from '@nethesis/vue-components'
import LoadError from '@/components/common/LoadError.vue'
import TablePaginator from '@/components/common/TablePaginator.vue'
import CreateOrEditGroupDrawer from '@/components/groups/CreateOrEditGroupDrawer.vue'
import DeleteGroupModal from '@/components/groups/DeleteGroupModal.vue'
import { paginationFields, textField, useViewState } from '@/composables/useViewState'
import { byNumber, byText, sortRows, useTableSort } from '@/composables/useTableSort'
import { DEFAULT_PAGE_SIZE, paginate } from '@/lib/common'
import {
  filterGroups,
  getGroupUsernames,
  isUserDomainGroup,
  MAX_GROUP_USERS_SHOWN,
  type Group,
} from '@/lib/groups/groups'
import { useGroups } from '@/queries/groups/groups'
import { useSectionReadOnly } from '@/queries/permissions/me'
import { useUsers } from '@/queries/users/users'

const { t } = useI18n()
const readOnly = useSectionReadOnly('users')
const { state: groupsState, refetch: refetchGroups } = useGroups()
const { state: usersState, refetch: refetchUsers } = useUsers()

const textFilter = ref('')
const pageNum = ref(1)
const pageSize = ref(DEFAULT_PAGE_SIZE)
const currentGroup = ref<Group | undefined>()
const isShownCreateOrEditGroupDrawer = ref(false)
const isShownDeleteGroupModal = ref(false)

const loading = computed(
  () => groupsState.value.status === 'pending' || usersState.value.status === 'pending',
)

const loadError = computed(() => groupsState.value.error ?? usersState.value.error)

const hasData = computed(
  () => groupsState.value.data !== undefined && usersState.value.data !== undefined,
)

const groups = computed(() => groupsState.value.data ?? [])

const users = computed(() => usersState.value.data ?? [])

const GROUP_SORT_KEYS = ['name', 'users'] as const

const { sortKey, sortDescending, setSortKey, setSortDescending, onSort, sortFields } = useTableSort(
  GROUP_SORT_KEYS,
  'name',
)

const sortOptions = computed(() => [
  { id: 'name', label: t('groups.group') },
  { id: 'users', label: t('groups.users') },
])

const filteredGroups = computed(() =>
  sortRows(
    filterGroups(groups.value, users.value, textFilter.value),
    sortKey.value,
    sortDescending.value,
    {
      name: byText((group: Group) => group.name),
      users: byNumber((group: Group) => getGroupUsernames(group, users.value).length),
    },
    'name',
  ),
)

const groupsPage = computed(() => paginate(filteredGroups.value, pageNum.value, pageSize.value))

useViewState(
  'groupsTable',
  {
    text: textField(textFilter),
    ...sortFields,
    ...paginationFields(pageNum, pageSize, () => filteredGroups.value.length),
  },
  { ready: () => hasData.value },
)

const isNoDataEmptyStateShown = computed(
  () => !loading.value && !loadError.value && groups.value.length === 0,
)

const isNoMatchEmptyStateShown = computed(
  () =>
    !loading.value &&
    !loadError.value &&
    groups.value.length > 0 &&
    filteredGroups.value.length === 0,
)

watch([textFilter, pageSize, sortKey, sortDescending], () => {
  pageNum.value = 1
})

watch(filteredGroups, () => {
  const lastPage = Math.max(1, Math.ceil(filteredGroups.value.length / pageSize.value))

  if (pageNum.value > lastPage) {
    pageNum.value = lastPage
  }
})

function getUsernames(group: Group) {
  return getGroupUsernames(group, users.value)
}

function showCreateGroupDrawer() {
  currentGroup.value = undefined
  isShownCreateOrEditGroupDrawer.value = true
}

function showEditGroupDrawer(group: Group) {
  currentGroup.value = group
  isShownCreateOrEditGroupDrawer.value = true
}

function showDeleteGroupModal(group: Group) {
  currentGroup.value = group
  isShownDeleteGroupModal.value = true
}

function showOnlyIfTruncated(instance: { reference: Element }): false | undefined {
  const name = instance.reference.querySelector('[data-group-name]')

  return name !== null && name.scrollWidth > name.clientWidth ? undefined : false
}

function getKebabMenuItems(group: Group): NeDropdownItem[] {
  return [
    {
      id: 'delete',
      label: t('common.delete'),
      icon: faTrash,
      danger: true,
      action: () => showDeleteGroupModal(group),
    },
  ]
}

function reload() {
  refetchGroups()
  refetchUsers()
}
</script>

<template>
  <div>
    <LoadError
      v-if="loadError"
      :error="loadError"
      :title="t('groups.cannot_retrieve_groups')"
      :class="{ 'mb-6': hasData }"
      @retry="reload"
    />
    <NeEmptyState
      v-if="isNoDataEmptyStateShown"
      :title="t('groups.no_groups_configured')"
      :description="t('groups.description')"
      :icon="faUsers"
      class="bg-elevation-2"
    >
      <NeButton v-if="!readOnly" kind="primary" size="lg" @click="showCreateGroupDrawer">
        <template #prefix>
          <FontAwesomeIcon :icon="faCirclePlus" class="size-4" aria-hidden="true" />
        </template>
        {{ t('groups.create_group') }}
      </NeButton>
    </NeEmptyState>
    <template v-else-if="!loadError || hasData">
      <div class="mb-4 grid gap-x-4 gap-y-2 sm:grid-cols-[1fr_auto] sm:items-center">
        <p class="text-tertiary-neutral max-w-2xl">
          {{ t('groups.description') }}
        </p>
        <NeButton
          v-if="!readOnly"
          kind="primary"
          size="lg"
          class="mt-2 justify-self-start sm:mt-0"
          :disabled="loading"
          @click="showCreateGroupDrawer"
        >
          <template #prefix>
            <FontAwesomeIcon :icon="faCirclePlus" class="size-4" aria-hidden="true" />
          </template>
          {{ t('groups.create_group') }}
        </NeButton>
      </div>
      <div class="mb-6 flex flex-wrap items-center gap-4">
        <NeTextInput
          v-model="textFilter"
          is-search
          :placeholder="t('groups.filter_groups')"
          :aria-label="t('groups.filter_groups')"
          :clear-search-label="t('ne_text_input.clear_search')"
          class="max-w-48 sm:max-w-sm"
        />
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
      <NeEmptyState
        v-if="isNoMatchEmptyStateShown"
        :title="t('groups.no_groups_found')"
        :description="t('common.try_different_words')"
        :icon="faMagnifyingGlass"
        class="bg-elevation-2"
      >
        <NeButton kind="tertiary" @click="textFilter = ''">
          {{ t('common.clear_filter') }}
        </NeButton>
      </NeEmptyState>
      <NeTable
        v-else
        :aria-label="t('users.tab_groups')"
        card-breakpoint="md"
        :loading="loading"
        :skeleton-columns="readOnly ? 2 : 3"
        :skeleton-rows="7"
        :sort-key="sortKey"
        :sort-descending="sortDescending"
      >
        <NeTableHead>
          <NeTableHeadCell sortable column-key="name" @sort="onSort">
            {{ t('groups.group') }}
          </NeTableHeadCell>
          <NeTableHeadCell sortable column-key="users" @sort="onSort">
            {{ t('groups.users') }}
          </NeTableHeadCell>
          <NeTableHeadCell v-if="!readOnly">
            <span class="sr-only">{{ t('common.actions') }}</span>
          </NeTableHeadCell>
        </NeTableHead>
        <NeTableBody>
          <NeTableRow v-for="group in groupsPage" :key="group.id">
            <NeTableCell :data-label="t('groups.group')">
              <div class="flex flex-wrap items-center gap-2">
                <NeTooltip
                  trigger-event="mouseenter focus"
                  placement="top"
                  :tippy-props="{ onShow: showOnlyIfTruncated }"
                  class="block min-w-0 md:max-w-3xs xl:max-w-xs"
                >
                  <template #trigger>
                    <span class="block wrap-anywhere md:truncate" data-group-name>{{
                      group.name
                    }}</span>
                  </template>
                  <template #content>{{ group.name }}</template>
                </NeTooltip>
                <NeBadgeV2
                  v-if="isUserDomainGroup(group)"
                  kind="gray"
                  size="xs"
                  data-testid="group-source-user-domain"
                >
                  {{ t('groups.from_user_domain') }}
                </NeBadgeV2>
              </div>
            </NeTableCell>
            <NeTableCell :data-label="t('groups.users')">
              <span v-if="getUsernames(group).length === 0">-</span>
              <div v-else class="flex flex-col items-start">
                <span class="wrap-anywhere">
                  {{ getUsernames(group).slice(0, MAX_GROUP_USERS_SHOWN).join(', ') }}
                </span>
                <NeTooltip
                  v-if="getUsernames(group).length > MAX_GROUP_USERS_SHOWN"
                  trigger-event="mouseenter focus"
                  placement="bottom"
                >
                  <template #trigger>
                    <button
                      type="button"
                      class="text-primary-700 dark:text-primary-500 text-left font-medium whitespace-nowrap"
                    >
                      {{
                        t(
                          'common.plus_n_more',
                          { count: getUsernames(group).length - MAX_GROUP_USERS_SHOWN },
                          getUsernames(group).length - MAX_GROUP_USERS_SHOWN,
                        )
                      }}
                    </button>
                  </template>
                  <template #content>
                    {{ getUsernames(group).slice(MAX_GROUP_USERS_SHOWN).join(', ') }}
                  </template>
                </NeTooltip>
              </div>
            </NeTableCell>
            <NeTableCell v-if="!readOnly" :data-label="t('common.actions')">
              <div class="-ml-2.5 flex gap-1 md:ml-0 md:justify-end">
                <NeButton kind="tertiary" @click="showEditGroupDrawer(group)">
                  <template #prefix>
                    <FontAwesomeIcon :icon="faPenToSquare" class="size-4" aria-hidden="true" />
                  </template>
                  {{ t('common.edit') }}
                </NeButton>
                <NeDropdown
                  :items="getKebabMenuItems(group)"
                  :align-to-right="true"
                  :open-menu-aria-label="t('groups.group_actions', { name: group.name })"
                />
              </div>
            </NeTableCell>
          </NeTableRow>
        </NeTableBody>
        <template #paginator>
          <TablePaginator
            v-model:page-num="pageNum"
            v-model:page-size="pageSize"
            :total-rows="filteredGroups.length"
          />
        </template>
      </NeTable>
    </template>
    <CreateOrEditGroupDrawer
      :is-shown="isShownCreateOrEditGroupDrawer"
      :current-group="currentGroup"
      :groups="groups"
      :users="users"
      @close="isShownCreateOrEditGroupDrawer = false"
    />
    <DeleteGroupModal
      :visible="isShownDeleteGroupModal"
      :group="currentGroup"
      @close="isShownDeleteGroupModal = false"
    />
  </div>
</template>
