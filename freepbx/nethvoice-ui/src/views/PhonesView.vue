<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import PageTitle from '@/components/common/PageTitle.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { NeTabs } from '@nethesis/vue-components'
import { vKeyboardTabs } from '@/lib/keyboardTabs'
import { useRouteTab } from '@/composables/useRouteTab'
import ReadOnlyNotice from '@/components/common/ReadOnlyNotice.vue'
import { useSectionReadOnly } from '@/queries/permissions/me'
import PhonesPanel from '@/components/phones/PhonesPanel.vue'
import PhoneModelsPanel from '@/components/phones/PhoneModelsPanel.vue'
import PhoneSettingsPanel from '@/components/phones/PhoneSettingsPanel.vue'

const TAB_NAMES = ['phones', 'models', 'settings'] as const

const { t } = useI18n()
const readOnly = useSectionReadOnly('phones')
const route = useRoute()
const { selectedTab } = useRouteTab(TAB_NAMES, 'phonesTabs')

const isModelDetailShown = computed(
  () =>
    selectedTab.value === 'models' && typeof route.query.model === 'string' && !!route.query.model,
)

const tabs = computed(() => [
  { name: 'phones', label: t('phones.tab_phones') },
  { name: 'models', label: t('phones.tab_models') },
  { name: 'settings', label: t('phones.tab_settings') },
])

function selectTab(tabName: string) {
  const tab = TAB_NAMES.find((name) => name === tabName)

  if (tab) {
    selectedTab.value = tab
  }
}
</script>

<template>
  <div>
    <template v-if="!isModelDetailShown">
      <PageTitle class="mb-8">{{ $t('phones.title') }}</PageTitle>
      <ReadOnlyNotice v-if="readOnly" class="mb-8" />
      <NeTabs
        v-keyboard-tabs
        :tabs="tabs"
        :selected="selectedTab"
        :sr-tabs-label="t('ne_tabs.tabs')"
        :sr-select-tab-label="t('ne_tabs.select_a_tab')"
        class="mb-8"
        @select-tab="selectTab"
      />
    </template>
    <PhonesPanel v-if="selectedTab === 'phones'" />
    <PhoneModelsPanel v-else-if="selectedTab === 'models'" />
    <PhoneSettingsPanel v-else-if="selectedTab === 'settings'" />
  </div>
</template>
