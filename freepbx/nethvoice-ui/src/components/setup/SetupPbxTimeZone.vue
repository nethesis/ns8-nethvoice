<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NeSkeleton } from '@nethesis/vue-components'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import { formatPbxDateTime } from '@/lib/setup/timeZone'

const { t, locale } = useI18n()
const runtimeConfigStore = useRuntimeConfigStore()
const MINUTE = 60_000

const now = ref(new Date())
let timer: ReturnType<typeof setTimeout> | undefined

function scheduleNextMinute() {
  timer = setTimeout(
    () => {
      now.value = new Date()
      scheduleNextMinute()
    },
    MINUTE - (Date.now() % MINUTE),
  )
}

scheduleNextMinute()
onBeforeUnmount(() => clearTimeout(timer))

const timeZone = computed(() => runtimeConfigStore.config.timeZone)

const timeZoneParts = computed(() => timeZone.value.split(/(?<=\/)/))

const currentTime = computed(() => formatPbxDateTime(timeZone.value, now.value, locale.value))
</script>

<template>
  <div class="flex flex-col" data-testid="setup-pbx-time-zone">
    <dl class="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div class="flex flex-col">
        <dt class="text-secondary-neutral mb-2 text-sm leading-6 font-medium">
          {{ t('setup.system.pbx_time_zone') }}
        </dt>
        <dd class="text-primary-neutral text-sm wrap-break-word">
          <NeSkeleton v-if="!runtimeConfigStore.loaded" :lines="1" />
          <template v-else-if="timeZone">
            <template v-for="(part, index) in timeZoneParts" :key="index"
              ><wbr v-if="index > 0" />{{ part }}</template
            >
          </template>
          <template v-else>{{ t('setup.system.time_zone_unavailable') }}</template>
        </dd>
      </div>
      <div class="flex flex-col">
        <dt class="text-secondary-neutral mb-2 text-sm leading-6 font-medium">
          {{ t('setup.system.current_time') }}
        </dt>
        <dd class="text-primary-neutral text-sm">
          <NeSkeleton v-if="!runtimeConfigStore.loaded" :lines="1" />
          <template v-else>{{ currentTime ?? t('setup.system.time_zone_unavailable') }}</template>
        </dd>
      </div>
    </dl>
    <p class="text-secondary-neutral mt-2 text-sm">
      {{ t('setup.system.pbx_time_zone_helper', { brand: runtimeConfigStore.config.brandName }) }}
    </p>
  </div>
</template>
