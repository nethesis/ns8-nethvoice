<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useQueryCache } from '@pinia/colada'
import { NeButton, NeTabs } from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCirclePlus } from '@fortawesome/free-solid-svg-icons'
import SetupStepLayout from './SetupStepLayout.vue'
import VoipTrunksManager from '@/components/trunks/VoipTrunksManager.vue'
import PhysicalTrunksManager from '@/components/trunks/PhysicalTrunksManager.vue'
import { vKeyboardTabs } from '@/lib/keyboardTabs'
import { useRouteTab } from '@/composables/useRouteTab'
import { useSetupNavigation } from '@/composables/useSetupNavigation'
import { OUTBOUND_ROUTES_KEY } from '@/lib/routes/outbound'
import { syncSetupOutboundRoutes } from '@/lib/setup/outboundRoutes'
import { useWizardState } from '@/queries/setup/wizardState'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import { useSetupStore } from '@/stores/setup'

const TAB_NAMES = ['voip', 'physical'] as const

const { t } = useI18n()
const { selectedTab } = useRouteTab(TAB_NAMES)
const { advancing, goToNextStep } = useSetupNavigation('trunks')
const queryCache = useQueryCache()
const setupStore = useSetupStore()
const runtimeConfigStore = useRuntimeConfigStore()
const { state: wizardState } = useWizardState()

const voipManager = useTemplateRef<InstanceType<typeof VoipTrunksManager>>('voipManager')
const physicalManager =
  useTemplateRef<InstanceType<typeof PhysicalTrunksManager>>('physicalManager')

const tabs = computed(() => [
  { name: 'voip', label: t('trunks.tab_voip') },
  { name: 'physical', label: t('trunks.tab_physical') },
])

const manager = computed(() =>
  selectedTab.value === 'voip' ? voipManager.value : physicalManager.value,
)

const createLabel = computed(() =>
  selectedTab.value === 'voip'
    ? t('trunks.voip.add_voip_trunk')
    : t('trunks.physical.add_physical_trunk'),
)

function saveAndContinue() {
  goToNextStep(async () => {
    try {
      setupStore.offeredTrunkKeys = await syncSetupOutboundRoutes({
        savedCountry: wizardState.value.data?.country,
        cachedCountry: setupStore.country,
        timeZone: runtimeConfigStore.config.timeZone,
        offeredTrunkKeys: setupStore.offeredTrunkKeys,
      })
    } finally {
      await queryCache.invalidateQueries({ key: [OUTBOUND_ROUTES_KEY] }).catch(() => undefined)
    }
  })
}

function selectTab(tabName: string) {
  const tab = TAB_NAMES.find((name) => name === tabName)

  if (tab && tab !== selectedTab.value) {
    selectedTab.value = tab
  }
}
</script>

<template>
  <SetupStepLayout
    step-id="trunks"
    :title="t('setup.trunks.title')"
    :next-loading="advancing"
    @next="saveAndContinue"
  >
    <template #description>
      <div class="text-secondary-neutral max-w-3xl">
        <p v-if="selectedTab === 'voip'">{{ t('setup.voip_trunks.description') }}</p>
        <p v-else>{{ t('setup.physical_trunks.description') }}</p>
        <p>{{ t('setup.voip_trunks.description_details') }}</p>
      </div>
    </template>
    <template v-if="manager?.isCreateActionShown" #actions>
      <NeButton kind="secondary" @click="manager.showCreateDrawer()">
        <template #prefix>
          <FontAwesomeIcon :icon="faCirclePlus" class="h-4 w-4" aria-hidden="true" />
        </template>
        {{ createLabel }}
      </NeButton>
    </template>
    <NeTabs
      v-keyboard-tabs
      :tabs="tabs"
      :selected="selectedTab"
      :sr-tabs-label="t('ne_tabs.tabs')"
      :sr-select-tab-label="t('ne_tabs.select_a_tab')"
      @select-tab="selectTab"
    />
    <VoipTrunksManager v-if="selectedTab === 'voip'" ref="voipManager" variant="setup" />
    <PhysicalTrunksManager v-else ref="physicalManager" variant="setup" />
  </SetupStepLayout>
</template>
