<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faCircleArrowRight,
  faCircleCheck,
  faCirclePlay,
  faCircleInfo,
  faCircleXmark,
  faFileLines,
  faTriangleExclamation,
  type IconDefinition,
} from '@fortawesome/free-solid-svg-icons'

const {
  status,
  version = undefined,
  label = undefined,
} = defineProps<{
  status: string
  version?: number
  label?: string
}>()

const { t, te } = useI18n()

type Appearance = { icon: IconDefinition; color: string }

const SUCCESS: Appearance = { icon: faCircleCheck, color: 'text-icon-enabled' }
const WARNING: Appearance = { icon: faTriangleExclamation, color: 'text-icon-warning' }
const DANGER: Appearance = { icon: faCircleXmark, color: 'text-danger' }
const INFO: Appearance = { icon: faCirclePlay, color: 'text-icon-info' }
const NEUTRAL: Appearance = { icon: faCircleXmark, color: 'text-icon-neutral' }
const DRAFT: Appearance = { icon: faFileLines, color: 'text-icon-neutral' }
const UNKNOWN: Appearance = { icon: faCircleInfo, color: 'text-icon-neutral' }

const APPEARANCES: Record<string, Appearance> = {
  ready: SUCCESS,
  completed: SUCCESS,
  ended_by_agent: SUCCESS,
  indexed: SUCCESS,
  published: SUCCESS,
  synced: SUCCESS,
  enabled: SUCCESS,
  transferred: { icon: faCircleArrowRight, color: 'text-icon-info' },
  modified: WARNING,
  pending_sync: WARNING,
  pending: WARNING,
  needs_verification: WARNING,
  interrupted: WARNING,
  unconfigured: WARNING,
  fallback: WARNING,
  failed: DANGER,
  invalid: DANGER,
  refresh_failed: DANGER,
  error: DANGER,
  denied: DANGER,
  active: INFO,
  running: INFO,
  processing: INFO,
  queued: INFO,
  accepted: INFO,
  draft: DRAFT,
  disabled: NEUTRAL,
  cancelled: NEUTRAL,
  revoked: NEUTRAL,
}

const appearance = computed(() => APPEARANCES[status] ?? UNKNOWN)

const text = computed(
  () => label ?? (te(`agents.status.${status}`) ? t(`agents.status.${status}`) : status),
)
</script>

<template>
  <span class="inline-flex items-center gap-2 whitespace-nowrap">
    <FontAwesomeIcon
      :icon="appearance.icon"
      :class="['size-4 shrink-0', appearance.color]"
      aria-hidden="true"
    />
    <span
      >{{ text }}<template v-if="version"> · v{{ version }}</template></span
    >
  </span>
</template>
