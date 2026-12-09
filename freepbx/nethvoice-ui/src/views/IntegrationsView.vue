<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import PageTitle from '@/components/common/PageTitle.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NeTabs } from '@nethesis/vue-components'
import { vKeyboardTabs } from '@/lib/keyboardTabs'
import { useRouteTab } from '@/composables/useRouteTab'
import ReadOnlyNotice from '@/components/common/ReadOnlyNotice.vue'
import { useSectionReadOnly } from '@/queries/permissions/me'
import PhonebookSourcesPanel from '@/components/integrations/PhonebookSourcesPanel.vue'
import VideoSourcesPanel from '@/components/integrations/VideoSourcesPanel.vue'
import ParameterizedUrlsPanel from '@/components/integrations/ParameterizedUrlsPanel.vue'
import CustomerCardsPanel from '@/components/integrations/CustomerCardsPanel.vue'
import AiPanel from '@/components/integrations/AiPanel.vue'

const TAB_NAMES = [
  'customer-cards',
  'video-sources',
  'phonebook',
  'parameterized-urls',
  'ai',
] as const

const { t } = useI18n()
const readOnly = useSectionReadOnly('integrations')
const { selectedTab } = useRouteTab(TAB_NAMES, 'integrationsTabs')

const tabs = computed(() => [
  { name: 'customer-cards', label: t('integrations.tab_customer_cards') },
  { name: 'video-sources', label: t('integrations.tab_video_sources') },
  { name: 'phonebook', label: t('integrations.tab_phonebook') },
  { name: 'parameterized-urls', label: t('integrations.tab_parameterized_urls') },
  { name: 'ai', label: t('integrations.tab_ai') },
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
    <PageTitle class="mb-8">{{ $t('integrations.title') }}</PageTitle>
    <ReadOnlyNotice v-if="readOnly" class="mb-8" />
    <div class="mb-8 overflow-x-auto">
      <NeTabs
        v-keyboard-tabs
        :tabs="tabs"
        :selected="selectedTab"
        :sr-tabs-label="t('ne_tabs.tabs')"
        :sr-select-tab-label="t('ne_tabs.select_a_tab')"
        class="min-w-max"
        @select-tab="selectTab"
      />
    </div>
    <CustomerCardsPanel v-if="selectedTab === 'customer-cards'" />
    <VideoSourcesPanel v-else-if="selectedTab === 'video-sources'" />
    <PhonebookSourcesPanel v-else-if="selectedTab === 'phonebook'" />
    <ParameterizedUrlsPanel v-else-if="selectedTab === 'parameterized-urls'" />
    <AiPanel v-else-if="selectedTab === 'ai'" />
  </div>
</template>
