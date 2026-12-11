<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { NeProgressBar } from '@nethesis/vue-components'
import { useUpdatingIndicator } from '@/composables/useUpdatingIndicator'

const { updating = false } = defineProps<{
  updating?: boolean
}>()

const isShown = useUpdatingIndicator(() => updating)
</script>

<template>
  <div class="relative">
    <div
      v-if="isShown"
      class="animate-fade-in absolute inset-x-0 top-0 z-10 overflow-hidden rounded-t-lg"
      role="status"
      data-testid="updating-table"
    >
      <NeProgressBar :progress="0" indeterminate size="sm" color="primary" />
      <span class="sr-only">{{ $t('common.updating') }}</span>
    </div>
    <slot />
  </div>
</template>
