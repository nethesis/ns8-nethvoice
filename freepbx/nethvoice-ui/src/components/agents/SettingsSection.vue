<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { NeHeading } from '@nethesis/vue-components'

const {
  title,
  description = '',
  divider = false,
} = defineProps<{ title: string; description?: string; divider?: boolean }>()
</script>

<template>
  <section
    :class="[
      'flex flex-col gap-6',
      divider && 'border-t border-gray-200 pt-10 dark:border-gray-700',
    ]"
  >
    <div>
      <NeHeading tag="h5">{{ title }}</NeHeading>
      <p v-if="description" class="text-tertiary-neutral mt-1 max-w-2xl">{{ description }}</p>
    </div>
    <slot />
  </section>
</template>
