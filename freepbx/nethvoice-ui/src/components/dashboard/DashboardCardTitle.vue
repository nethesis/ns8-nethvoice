<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { NeHeading } from '@nethesis/vue-components'
import { type IconDefinition } from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'

const { title, icon } = defineProps<{ title: string; icon: IconDefinition }>()
</script>

<template>
  <span class="text-secondary-neutral flex min-w-0 items-start gap-3">
    <span class="flex h-lh shrink-0 items-center text-base">
      <FontAwesomeIcon :icon="icon" class="size-5" aria-hidden="true" />
    </span>
    <NeHeading tag="h6" class="text-inherit">{{ title }}</NeHeading>
  </span>
</template>
