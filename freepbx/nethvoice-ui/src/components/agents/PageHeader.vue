<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import PageTitle from '@/components/common/PageTitle.vue'

const { title = '', description = '' } = defineProps<{
  title?: string
  description?: string
}>()
</script>

<template>
  <div>
    <div v-if="title || $slots.badges" class="mb-2 flex flex-wrap items-center gap-3">
      <PageTitle>{{ title }}</PageTitle>
      <slot name="badges" />
    </div>
    <div
      v-if="description || $slots.default"
      :class="[
        $slots.notice || !title ? 'mb-4' : 'mb-8',
        'flex flex-col items-start justify-between gap-4 sm:flex-row',
      ]"
    >
      <p v-if="description" class="text-tertiary-neutral max-w-2xl">{{ description }}</p>
      <div v-if="$slots.default" class="flex shrink-0 flex-wrap gap-4">
        <slot />
      </div>
    </div>
    <div v-if="$slots.notice" class="mb-8 max-w-2xl">
      <slot name="notice" />
    </div>
  </div>
</template>
