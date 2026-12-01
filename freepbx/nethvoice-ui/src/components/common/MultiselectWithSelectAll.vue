<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  NeButton,
  NeMultiselectCombobox,
  type NeMultiselectComboboxOption,
} from '@nethesis/vue-components'

defineOptions({ inheritAttrs: false })

const {
  options,
  label,
  disabled = false,
  noResultsLabel,
  noOptionsLabel,
  userInputLabel,
  optionalLabel,
  limitedOptionsLabel,
} = defineProps<{
  options: NeMultiselectComboboxOption[]
  label: string
  disabled?: boolean
  noResultsLabel: string
  noOptionsLabel: string
  userInputLabel: string
  optionalLabel: string
  limitedOptionsLabel: string
}>()

const model = defineModel<NeMultiselectComboboxOption[]>({ default: () => [] })

const { t } = useI18n()
const comboboxRef = useTemplateRef<{ focus(): void }>('comboboxRef')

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

defineExpose({ focus: () => comboboxRef.value?.focus() })
</script>

<template>
  <div class="flex flex-col items-start gap-2">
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
    <NeButton
      v-if="selectableOptions.length > 0"
      kind="tertiary"
      size="sm"
      :disabled="disabled"
      @click="toggleAll"
    >
      {{ allSelected ? t('common.deselect_all') : t('common.select_all') }}
      <span class="sr-only">{{ label }}</span>
    </NeButton>
  </div>
</template>
