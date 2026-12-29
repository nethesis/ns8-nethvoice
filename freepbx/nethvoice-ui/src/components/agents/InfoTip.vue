<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { NeTooltip } from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCircleInfo } from '@fortawesome/free-solid-svg-icons'

const { text, label } = defineProps<{ text: string; label: string }>()
</script>

<template>
  <NeTooltip trigger-event="mouseenter focus" placement="top">
    <template #trigger>
      <button type="button" class="inline-flex align-middle" :aria-label="label">
        <FontAwesomeIcon
          :icon="faCircleInfo"
          class="size-4 text-indigo-500 dark:text-indigo-300"
          aria-hidden="true"
        />
      </button>
    </template>
    <template #content>{{ text }}</template>
  </NeTooltip>
</template>
