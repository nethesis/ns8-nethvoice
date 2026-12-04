<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { NeTextInput } from '@nethesis/vue-components'

const {
  value,
  label,
  helperText = '',
} = defineProps<{
  value: string
  label: string
  helperText?: string
}>()
</script>

<template>
  <NeTextInput :model-value="value" :label="label" :helper-text="helperText" readonly>
    <template v-if="$slots.tooltip" #tooltip>
      <slot name="tooltip" />
    </template>
  </NeTextInput>
</template>
