<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useQueryCache } from '@pinia/colada'
import { NeSkeleton } from '@nethesis/vue-components'
import SetupStepLayout from './SetupStepLayout.vue'
import OutboundRoutesTable from '@/components/routes/OutboundRoutesTable.vue'
import { useSetupNavigation } from '@/composables/useSetupNavigation'
import { OUTBOUND_ROUTES_KEY } from '@/lib/routes/outbound'
import { syncSetupOutboundRoutes } from '@/lib/setup/outboundRoutes'
import { useOutboundRoutes } from '@/queries/routes/outbound'
import { usePbxCountry } from '@/queries/setup/pbxCountry'
import { useWizardState } from '@/queries/setup/wizardState'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import { useSetupStore } from '@/stores/setup'

const queryCache = useQueryCache()
const setupStore = useSetupStore()
const runtimeConfigStore = useRuntimeConfigStore()
const { state: routesState } = useOutboundRoutes()
const { state: wizardState } = useWizardState()
const { advancing, goToNextStep } = useSetupNavigation('outbound-routes')
const syncing = ref(true)

usePbxCountry()

onMounted(async () => {
  await syncSetupOutboundRoutes(
    {
      savedCountry: wizardState.value.data?.country,
      cachedCountry: setupStore.country,
      timeZone: runtimeConfigStore.config.timeZone,
      offeredTrunkKeys: setupStore.offeredTrunkKeys,
    },
    { createDefaults: false },
  )
    .then((offered) => (setupStore.offeredTrunkKeys = offered))
    .catch(() => undefined)
  await queryCache.invalidateQueries({ key: [OUTBOUND_ROUTES_KEY] }).catch(() => undefined)
  syncing.value = false
})
</script>

<template>
  <SetupStepLayout
    step-id="outbound-routes"
    :title="$t('setup.outbound_routes.title')"
    :next-loading="advancing"
    :next-disabled="syncing || routesState.status === 'pending'"
    @next="goToNextStep()"
  >
    <template #description>
      <p class="text-secondary-neutral max-w-3xl">
        {{ $t('setup.outbound_routes.description_line_1') }}<br />
        {{ $t('setup.outbound_routes.description_line_2') }}
      </p>
    </template>
    <NeSkeleton v-if="syncing" :lines="4" aria-busy="true" />
    <OutboundRoutesTable v-else :show-filters="false" variant="setup" />
  </SetupStepLayout>
</template>
