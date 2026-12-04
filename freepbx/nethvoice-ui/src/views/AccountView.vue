<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import PageTitle from '@/components/common/PageTitle.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NeTabs } from '@nethesis/vue-components'
import ApiKeysPanel from '@/components/account/apiKeys/ApiKeysPanel.vue'
import GeneralPanel from '@/components/account/GeneralPanel.vue'
import { useRouteTab } from '@/composables/useRouteTab'
import { vKeyboardTabs } from '@/lib/keyboardTabs'

const TAB_NAMES = ['general', 'api-keys'] as const

const { t } = useI18n()
const { selectedTab } = useRouteTab(TAB_NAMES, 'accountTabs')

const tabs = computed(() => [
  { name: 'general', label: t('account.general') },
  { name: 'api-keys', label: t('account.api_keys') },
])

function selectTab(tabName: string) {
  const tab = TAB_NAMES.find((name) => name === tabName)

  if (tab && tab !== selectedTab.value) {
    selectedTab.value = tab
  }
}
</script>

<template>
  <div>
    <PageTitle class="mb-8">{{ t('account.title') }}</PageTitle>
    <NeTabs
      v-keyboard-tabs
      :tabs="tabs"
      :selected="selectedTab"
      :sr-tabs-label="t('ne_tabs.tabs')"
      :sr-select-tab-label="t('ne_tabs.select_a_tab')"
      class="mb-8"
      @select-tab="selectTab"
    />
    <GeneralPanel v-if="selectedTab === 'general'" />
    <ApiKeysPanel v-else />
  </div>
</template>
