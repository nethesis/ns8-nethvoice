<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NeTextArea } from '@nethesis/vue-components'

const {
  values,
  label,
  helperText = '',
} = defineProps<{
  values: string[]
  label: string
  helperText?: string
}>()

const LINE_LENGTH = 50

const MAX_ROWS = 4

const { t } = useI18n()

const text = computed(() => values.join(', '))

const rows = computed(() =>
  Math.min(MAX_ROWS, Math.max(1, Math.ceil(text.value.length / LINE_LENGTH))),
)
</script>

<template>
  <NeTextArea
    :model-value="text"
    :label="label"
    :helper-text="helperText"
    :rows="rows"
    :placeholder="t('common.none')"
    disabled
  />
</template>
