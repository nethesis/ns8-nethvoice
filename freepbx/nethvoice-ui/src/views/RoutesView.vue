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
import InboundRoutesPanel from '@/components/routes/InboundRoutesPanel.vue'
import OutboundRoutesPanel from '@/components/routes/OutboundRoutesPanel.vue'

const TAB_NAMES = ['inbound', 'outbound'] as const

const { t } = useI18n()
const readOnly = useSectionReadOnly('routes')
const { selectedTab } = useRouteTab(TAB_NAMES, 'routesTabs')

const tabs = computed(() => [
  { name: 'inbound', label: t('routes.tab_inbound') },
  { name: 'outbound', label: t('routes.tab_outbound') },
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
    <PageTitle class="mb-8">{{ $t('routes.title') }}</PageTitle>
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
    <InboundRoutesPanel v-if="selectedTab === 'inbound'" />
    <OutboundRoutesPanel v-else-if="selectedTab === 'outbound'" />
  </div>
</template>
