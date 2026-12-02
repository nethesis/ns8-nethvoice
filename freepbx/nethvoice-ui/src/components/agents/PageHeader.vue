<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { NeButton } from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faArrowLeft } from '@fortawesome/free-solid-svg-icons'

const {
  title = '',
  description = '',
  backLabel = '',
} = defineProps<{
  title?: string
  description?: string
  backLabel?: string
}>()

const emit = defineEmits<{ back: [] }>()
</script>

<template>
  <div>
    <NeButton v-if="backLabel" kind="tertiary" class="mb-6 -ml-3" @click="emit('back')">
      <template #prefix>
        <FontAwesomeIcon :icon="faArrowLeft" class="size-4" aria-hidden="true" />
      </template>
      {{ backLabel }}
    </NeButton>
    <div v-if="title || $slots.badges" class="mb-2 flex flex-wrap items-center gap-3">
      <h1 class="text-primary-neutral text-2xl font-medium wrap-anywhere">{{ title }}</h1>
      <slot name="badges" />
    </div>
    <div
      v-if="description || $slots.default"
      :class="[
        $slots.notice ? 'mb-4' : 'mb-8',
        'flex flex-col items-start justify-between gap-4 sm:flex-row',
      ]"
    >
      <p v-if="description" class="text-secondary-neutral max-w-2xl">{{ description }}</p>
      <div v-if="$slots.default" class="flex shrink-0 flex-wrap gap-4">
        <slot />
      </div>
    </div>
    <div v-if="$slots.notice" class="mb-8 max-w-2xl">
      <slot name="notice" />
    </div>
  </div>
</template>
