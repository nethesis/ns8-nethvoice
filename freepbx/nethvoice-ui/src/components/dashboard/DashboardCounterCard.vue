<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, type RouteLocationRaw } from 'vue-router'
import { NeCard, NeHeading, NeSkeleton, NeTooltip } from '@nethesis/vue-components'
import { type IconDefinition } from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { abbreviateNumber } from '@/lib/common'

const {
  counterId,
  title,
  icon,
  counter = undefined,
  loading = false,
  to = undefined,
} = defineProps<{
  counterId: string
  title: string
  icon: IconDefinition
  counter?: number
  loading?: boolean
  to?: RouteLocationRaw
}>()

const { locale } = useI18n()

const ABBREVIATION_THRESHOLD = 10_000

const formattedCounter = computed(() =>
  counter === undefined ? '' : new Intl.NumberFormat(locale.value).format(counter),
)

const isAbbreviated = computed(() => counter !== undefined && counter >= ABBREVIATION_THRESHOLD)

const abbreviatedCounter = computed(() =>
  counter === undefined ? '' : abbreviateNumber(counter, locale.value, ABBREVIATION_THRESHOLD),
)

const linkTag = computed(() => (to ? RouterLink : 'span'))
const titleTag = computed(() => (to ? RouterLink : 'div'))
const linkAttrs = computed(() => (to ? { to } : {}))
const titleLinkAttrs = computed(() => (to ? { to, tabindex: -1, 'aria-hidden': 'true' } : {}))
</script>

<template>
  <NeCard :data-testid="`counter-${counterId}`" class="flex flex-col">
    <template #title>
      <div class="flex items-start gap-3">
        <span class="flex h-lh shrink-0 items-center text-base">
          <FontAwesomeIcon :icon="icon" class="text-secondary-neutral size-5" aria-hidden="true" />
        </span>
        <component
          :is="titleTag"
          v-bind="titleLinkAttrs"
          :class="['text-secondary-neutral min-w-0', to && 'hover:underline']"
          data-testid="counter-title"
        >
          <NeHeading tag="h6" class="inline text-inherit">{{ title }}</NeHeading>
        </component>
      </div>
    </template>
    <template #topRight>
      <template v-if="!loading">
        <span v-if="counter === undefined" class="text-tertiary-neutral text-4xl font-medium">
          <span aria-hidden="true">-</span>
          <span class="sr-only">{{ $t('dashboard.not_available') }}</span>
        </span>
        <component
          :is="linkTag"
          v-else
          v-bind="linkAttrs"
          :aria-label="to ? `${title}: ${formattedCounter}` : undefined"
          :class="[
            'text-secondary text-4xl font-medium tabular-nums',
            to &&
              'focus-visible:ring-primary-500 dark:focus-visible:ring-primary-300 rounded-sm focus:outline-hidden focus-visible:ring-2',
          ]"
          data-testid="counter-value"
        >
          <NeTooltip v-if="isAbbreviated" trigger-event="mouseenter focus" placement="auto">
            <template #trigger>
              <span aria-hidden="true" data-testid="counter-abbreviated">{{
                abbreviatedCounter
              }}</span>
              <span class="sr-only">{{ formattedCounter }}</span>
            </template>
            <template #content>{{ formattedCounter }}</template>
          </NeTooltip>
          <template v-else>{{ formattedCounter }}</template>
        </component>
      </template>
    </template>
    <NeSkeleton v-if="loading" :lines="2" class="w-full" />
  </NeCard>
</template>
