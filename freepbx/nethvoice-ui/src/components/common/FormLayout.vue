<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
const {
  title = '',
  description = '',
  smallHeading = false,
  headingId,
} = defineProps<{
  title?: string
  description?: string
  smallHeading?: boolean
  headingId?: string
}>()
</script>

<template>
  <div class="flex flex-col md:flex-row">
    <div class="sm:mr-6 md:w-5/12">
      <h2
        v-if="title || $slots.title"
        :id="headingId"
        :class="['mb-2 font-medium', smallHeading ? 'text-base' : 'text-lg']"
      >
        <slot name="title">
          {{ title }}
        </slot>
      </h2>
      <p
        v-if="description || $slots.description"
        class="mb-8 text-sm font-normal text-gray-500 dark:text-gray-400"
      >
        <slot name="description">
          {{ description }}
        </slot>
      </p>
    </div>
    <div class="md:w-7/12">
      <slot></slot>
    </div>
  </div>
</template>
