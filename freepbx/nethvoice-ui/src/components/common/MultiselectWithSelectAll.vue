<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NeButton,
  NeDropdown,
  NeMultiselectCombobox,
  type NeDropdownItem,
  type NeMultiselectComboboxOption,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faChevronDown, faCircleMinus, faCirclePlus } from '@fortawesome/free-solid-svg-icons'
import {
  addGroupOptions,
  groupsWithSelectedOptions,
  removeGroupOptions,
  type OptionGroup,
} from '@/lib/users/groupSelection'
import ReadOnlyListField from './ReadOnlyListField.vue'

defineOptions({ inheritAttrs: false })

const {
  options,
  label,
  disabled = false,
  readOnly = false,
  noResultsLabel,
  noOptionsLabel,
  userInputLabel,
  optionalLabel,
  limitedOptionsLabel,
  groups = [],
} = defineProps<{
  options: NeMultiselectComboboxOption[]
  label: string
  disabled?: boolean
  readOnly?: boolean
  noResultsLabel: string
  noOptionsLabel: string
  userInputLabel: string
  optionalLabel: string
  limitedOptionsLabel: string
  groups?: OptionGroup[]
}>()

const model = defineModel<NeMultiselectComboboxOption[]>({ default: () => [] })

const { t } = useI18n()
const comboboxRef = useTemplateRef<{ focus(): void }>('comboboxRef')
const addGroupRef = useTemplateRef<{ $el: HTMLElement }>('addGroupRef')
const removeGroupRef = useTemplateRef<{ $el: HTMLElement }>('removeGroupRef')
const groupResult = ref<{ selection: string; text: string } | null>(null)

const selectableOptions = computed(() => options.filter((option) => !option.disabled))

const isSelected = (option: NeMultiselectComboboxOption) =>
  model.value.some((selected) => selected.id === option.id)

const isLocked = (option: NeMultiselectComboboxOption) =>
  options.some((candidate) => candidate.id === option.id && candidate.disabled)

const allSelected = computed(
  () => selectableOptions.value.length > 0 && selectableOptions.value.every(isSelected),
)

function toggleAll() {
  model.value = allSelected.value
    ? model.value.filter(isLocked)
    : [...model.value, ...selectableOptions.value.filter((option) => !isSelected(option))]
}

const removableGroups = computed(() => groupsWithSelectedOptions(groups, model.value, options))

const selectionKey = (selection: NeMultiselectComboboxOption[]) =>
  selection.map((option) => option.id).join('\n')

const groupStatus = computed(() =>
  groupResult.value && groupResult.value.selection === selectionKey(model.value)
    ? groupResult.value.text
    : '',
)

function describeAddition(group: OptionGroup, added: number, eligible: number, skipped: number) {
  const name = { group: group.label }
  const outcome =
    added > 0
      ? t('users.group_users_added', { ...name, count: added }, added)
      : eligible > 0
        ? t('users.group_users_already_selected', name, eligible)
        : t('users.group_no_users_added', name)

  return skipped > 0
    ? `${outcome} ${t('users.group_users_not_listed', { count: skipped }, skipped)}`
    : outcome
}

const focusMenuButton = (menu: { $el: HTMLElement } | null) =>
  menu?.$el.querySelector('button')?.focus()

async function addGroup(group: OptionGroup) {
  const { selection, added, eligible, skipped } = addGroupOptions(model.value, options, group)
  model.value = selection
  groupResult.value = {
    selection: selectionKey(selection),
    text: describeAddition(group, added, eligible, skipped),
  }
  await nextTick()
  focusMenuButton(addGroupRef.value)
}

async function removeGroup(group: OptionGroup) {
  const { selection, removed } = removeGroupOptions(model.value, options, group)
  model.value = selection
  groupResult.value = {
    selection: selectionKey(selection),
    text: t('users.group_users_removed', { group: group.label, count: removed }, removed),
  }
  await nextTick()
  focusMenuButton(removeGroupRef.value ?? addGroupRef.value)
}

const addGroupItems = computed<NeDropdownItem[]>(() =>
  groups.map((group) => ({
    id: group.id,
    label: group.label,
    disabled,
    action: () => void addGroup(group),
  })),
)

const removeGroupItems = computed<NeDropdownItem[]>(() =>
  removableGroups.value.map((group) => ({
    id: group.id,
    label: group.label,
    disabled,
    action: () => void removeGroup(group),
  })),
)

const MENU_OPENING_KEYS = ['Enter', ' ', 'ArrowDown', 'ArrowUp']

function placeMenuBeforeKeyboardOpening(event: KeyboardEvent) {
  const button = event.target

  if (
    button instanceof HTMLButtonElement &&
    MENU_OPENING_KEYS.includes(event.key) &&
    button.getAttribute('aria-expanded') !== 'true'
  ) {
    button.click()
  }
}

const GROUP_BUTTON_CLASSES =
  'text-primary-700 hover:text-primary-800 dark:text-primary-500 dark:hover:text-primary-400 in-focus-visible:ring-primary-500 dark:in-focus-visible:ring-primary-300 dark:in-focus-visible:ring-offset-primary-950 flex items-center gap-2 rounded px-2 py-1 text-sm font-medium hover:bg-gray-200/70 in-focus-visible:ring-2 in-focus-visible:ring-offset-2 in-focus-visible:ring-offset-white dark:hover:bg-gray-600/30'

defineExpose({ focus: () => comboboxRef.value?.focus() })
</script>

<template>
  <ReadOnlyListField v-if="readOnly" :values="model.map((option) => option.label)" :label="label" />
  <div v-else class="flex flex-col items-start gap-2">
    <NeMultiselectCombobox
      ref="comboboxRef"
      v-bind="$attrs"
      v-model="model"
      :label="label"
      :options="options"
      :disabled="disabled"
      :no-results-label="noResultsLabel"
      :no-options-label="noOptionsLabel"
      :user-input-label="userInputLabel"
      :optional-label="optionalLabel"
      :limited-options-label="limitedOptionsLabel"
      class="w-full"
    />
    <div v-if="selectableOptions.length > 0" class="flex flex-wrap items-center gap-2">
      <NeButton kind="tertiary" size="sm" :disabled="disabled" @click="toggleAll">
        {{ allSelected ? t('common.deselect_all') : t('common.select_all') }}
        <span class="sr-only">{{ label }}</span>
      </NeButton>
      <NeDropdown
        v-if="addGroupItems.length > 0"
        ref="addGroupRef"
        :items="addGroupItems"
        :open-menu-aria-label="t('users.add_group_to', { field: label })"
        menu-classes="max-h-72 overflow-y-auto"
        @keydown.capture="placeMenuBeforeKeyboardOpening"
      >
        <template #button>
          <span aria-hidden="true" :class="GROUP_BUTTON_CLASSES">
            <FontAwesomeIcon :icon="faCirclePlus" class="size-4" aria-hidden="true" />
            {{ t('users.add_group') }}
            <FontAwesomeIcon :icon="faChevronDown" class="size-4" aria-hidden="true" />
          </span>
        </template>
      </NeDropdown>
      <NeDropdown
        v-if="removeGroupItems.length > 0"
        ref="removeGroupRef"
        :items="removeGroupItems"
        :open-menu-aria-label="t('users.remove_group_from', { field: label })"
        menu-classes="max-h-72 overflow-y-auto"
        @keydown.capture="placeMenuBeforeKeyboardOpening"
      >
        <template #button>
          <span aria-hidden="true" :class="GROUP_BUTTON_CLASSES">
            <FontAwesomeIcon :icon="faCircleMinus" class="size-4" aria-hidden="true" />
            {{ t('users.remove_group') }}
            <FontAwesomeIcon :icon="faChevronDown" class="size-4" aria-hidden="true" />
          </span>
        </template>
      </NeDropdown>
    </div>
    <div v-if="groups.length > 0" role="status" class="text-secondary-neutral -mt-2 text-sm">
      <p v-if="groupStatus" class="mt-2">{{ groupStatus }}</p>
    </div>
  </div>
</template>
