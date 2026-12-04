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
import AgentsPanel from '@/components/agents/AgentsPanel.vue'
import AgentTrunksPanel from '@/components/agents/AgentTrunksPanel.vue'
import AgentActivityPanel from '@/components/agents/AgentActivityPanel.vue'
import ReadOnlyNotice from '@/components/common/ReadOnlyNotice.vue'
import { AGENTS_SECTION } from '@/lib/permissions/permissions'
import { useSectionReadOnly } from '@/queries/permissions/me'

const TAB_NAMES = ['agents', 'trunks', 'activity'] as const

const { t } = useI18n()
const { selectedTab } = useRouteTab(TAB_NAMES, 'agentsTabs')
const readOnly = useSectionReadOnly(AGENTS_SECTION)

const tabs = computed(() => [
  { name: 'agents', label: t('agents.tab_agents') },
  { name: 'trunks', label: t('agents.tab_trunks') },
  { name: 'activity', label: t('agents.tab_activity') },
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
    <PageTitle class="mb-8">{{ t('agents.title') }}</PageTitle>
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
    <AgentsPanel v-if="selectedTab === 'agents'" :read-only="readOnly" />
    <AgentTrunksPanel v-else-if="selectedTab === 'trunks'" :read-only="readOnly" />
    <AgentActivityPanel v-else-if="selectedTab === 'activity'" />
  </div>
</template>
