<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { NeEmptyState } from '@nethesis/vue-components'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'

const {
  icon = undefined,
  title,
  description = '',
} = defineProps<{ icon?: IconDefinition; title: string; description?: string }>()
</script>

<template>
  <NeEmptyState :title="title" :description="description" :icon="icon" class="bg-elevation-0">
    <template v-if="$slots.default" #default>
      <div class="flex justify-center">
        <slot />
      </div>
    </template>
  </NeEmptyState>
</template>
