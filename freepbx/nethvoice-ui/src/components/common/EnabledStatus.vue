<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { faCircleCheck, faCircleXmark } from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const {
  enabled,
  label = undefined,
  showLabel = true,
} = defineProps<{
  enabled: boolean
  label?: string
  showLabel?: boolean
}>()

const { t } = useI18n()

const text = computed(() => label ?? (enabled ? t('common.enabled') : t('common.disabled')))
</script>

<template>
  <span class="flex items-center gap-2">
    <FontAwesomeIcon
      :icon="enabled ? faCircleCheck : faCircleXmark"
      :class="['size-4 shrink-0', enabled ? 'text-icon-enabled' : 'text-icon-neutral']"
      aria-hidden="true"
    />
    <span :class="{ 'sr-only': !showLabel }">{{ text }}</span>
  </span>
</template>
