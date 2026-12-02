<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { NeCard, NeHeading } from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import InfoTip from '@/components/agents/InfoTip.vue'

const {
  title,
  value,
  icon = undefined,
  tooltip = '',
  note = '',
  testid = undefined,
} = defineProps<{
  title: string
  value: string | number
  icon?: IconDefinition
  tooltip?: string
  note?: string
  testid?: string
}>()

const { t } = useI18n()
</script>

<template>
  <NeCard class="flex h-full flex-col">
    <template #title>
      <div class="flex items-start gap-3">
        <FontAwesomeIcon
          v-if="icon"
          :icon="icon"
          class="text-secondary-neutral size-5 shrink-0"
          aria-hidden="true"
        />
        <div class="text-secondary-neutral min-w-0">
          <NeHeading tag="h6" class="inline text-inherit uppercase">{{ title }}</NeHeading>
          <InfoTip
            v-if="tooltip"
            class="ml-2"
            :text="tooltip"
            :label="t('agents.agent_editor.more_info', { name: title })"
          />
        </div>
      </div>
    </template>
    <template #topRight>
      <div
        class="text-secondary text-4xl font-medium whitespace-nowrap tabular-nums"
        :data-testid="testid"
      >
        {{ value }}
      </div>
    </template>
    <p v-if="note" class="text-tertiary-neutral pt-2 text-sm">{{ note }}</p>
  </NeCard>
</template>
