<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NeButton, NeTabs } from '@nethesis/vue-components'
import { faArrowUpRightFromSquare } from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import ApiKeysPanel from '@/components/settings/apiKeys/ApiKeysPanel.vue'
import GeneralSettingsPanel from '@/components/settings/GeneralSettingsPanel.vue'
import { useRouteTab } from '@/composables/useRouteTab'
import { FREEPBX_ADMIN_URL } from '@/lib/config'
import { vKeyboardTabs } from '@/lib/keyboardTabs'
import { usePermissions } from '@/queries/permissions/me'

const TAB_NAMES = ['general', 'api-keys'] as const

const { t } = useI18n()
const { isSuperadmin, can } = usePermissions()
const { selectedTab } = useRouteTab(TAB_NAMES)

const canGeneral = computed(() => can('settings'))
const currentTab = computed(() => (canGeneral.value ? selectedTab.value : 'api-keys'))

const tabs = computed(() => [
  ...(canGeneral.value ? [{ name: 'general', label: t('settings.tab_general') }] : []),
  { name: 'api-keys', label: t('settings.tab_api_keys') },
])

function selectTab(tabName: string) {
  const tab = TAB_NAMES.find((name) => name === tabName)

  if (tab && tab !== currentTab.value) {
    selectedTab.value = tab
  }
}

function openAdvancedSettings() {
  window.open(FREEPBX_ADMIN_URL, '_blank', 'noopener')
}
</script>

<template>
  <div>
    <div class="mb-7 flex flex-wrap items-start justify-between gap-4">
      <h1 class="text-primary-neutral text-2xl font-medium">{{ $t('settings.title') }}</h1>
      <NeButton v-if="isSuperadmin" kind="secondary" size="lg" @click="openAdvancedSettings">
        <template #prefix>
          <FontAwesomeIcon :icon="faArrowUpRightFromSquare" class="size-4" aria-hidden="true" />
        </template>
        {{ $t('settings.advanced_settings') }}
      </NeButton>
    </div>
    <div class="mb-8 overflow-x-auto">
      <NeTabs
        v-keyboard-tabs
        :tabs="tabs"
        :selected="currentTab"
        :sr-tabs-label="t('ne_tabs.tabs')"
        :sr-select-tab-label="t('ne_tabs.select_a_tab')"
        class="min-w-max"
        @select-tab="selectTab"
      />
    </div>
    <GeneralSettingsPanel v-if="currentTab === 'general'" />
    <ApiKeysPanel v-else />
  </div>
</template>
