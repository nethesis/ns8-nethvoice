<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  NeButton,
  NeCheckbox,
  NeInlineNotification,
  NeSideDrawer,
  NeTabs,
  NeTextInput,
} from '@nethesis/vue-components'
import { useI18n } from 'vue-i18n'
import type { Destination } from '@/composables/agents/useDestinations'
export type DestinationSelection = {
  extensions: Record<string, string>
  queues: Record<string, string>
}
const props = defineProps<{
  isShown: boolean
  selection: DestinationSelection
  extensions: Destination[]
  queues: Destination[]
}>()
const emit = defineEmits<{ close: []; save: [value: DestinationSelection] }>()
const { t } = useI18n()
const MAX_EXTENSIONS = 100
const draft = ref<DestinationSelection>({ extensions: {}, queues: {} })
const tab = ref<'extensions' | 'queues'>('queues')
const search = ref('')
watch(
  () => props.isShown,
  (shown) => {
    if (!shown) return
    draft.value = JSON.parse(JSON.stringify(props.selection))
    tab.value = 'queues'
    search.value = ''
  },
  { immediate: true },
)
const list = computed(() => (tab.value === 'queues' ? props.queues : props.extensions))
const map = computed(() => draft.value[tab.value])
const count = computed(() => Object.keys(map.value).length)
const visible = computed(() => {
  const query = search.value.trim().toLocaleLowerCase()
  return list.value.filter(
    (item) =>
      !query || item.name.toLocaleLowerCase().includes(query) || item.number.includes(query),
  )
})
const tabs = computed(() => [
  {
    name: 'queues',
    label: t('agents.destinations.queues_tab', {
      count: Object.keys(draft.value.queues).length,
    }),
  },
  {
    name: 'extensions',
    label: t('agents.destinations.extensions_tab', {
      count: Object.keys(draft.value.extensions).length,
    }),
  },
])
const tooMany = computed(() => Object.keys(draft.value.extensions).length > MAX_EXTENSIONS)
function toggle(id: string, on: boolean) {
  if (on) {
    if (!(id in map.value)) map.value[id] = ''
  } else delete map.value[id]
}
function setAll(on: boolean) {
  for (const item of list.value) toggle(item.id, on)
}
function selectTab(value: string) {
  tab.value = value === 'queues' ? 'queues' : 'extensions'
  search.value = ''
}
</script>
<template>
  <NeSideDrawer
    :is-shown="isShown"
    :title="t('agents.destinations.manage')"
    :close-aria-label="t('shell.close_side_drawer')"
    @close="emit('close')"
  >
    <div class="flex flex-col gap-6">
      <p class="text-tertiary-neutral">{{ t('agents.destinations.help') }}</p>
      <NeTabs
        :tabs="tabs"
        :selected="tab"
        :sr-select-tab-label="t('agents.destinations.select_tab')"
        :sr-tabs-label="t('agents.destinations.types')"
        @select-tab="selectTab"
      />
      <NeTextInput
        v-model="search"
        is-search
        :placeholder="
          t(
            tab === 'queues'
              ? 'agents.destinations.filter_queues'
              : 'agents.destinations.filter_extensions',
          )
        "
        :clear-search-label="t('ne_text_input.clear_search')"
      />
      <div class="-mt-2 flex items-center gap-2">
        <span class="text-tertiary-neutral">{{
          t('agents.destinations.selected_count', { count, total: list.length })
        }}</span>
        <NeButton
          v-if="list.length && count === list.length"
          kind="tertiary"
          size="sm"
          @click="setAll(false)"
          >{{ t('ne_dropdown_filter.clear_selection') }}</NeButton
        >
        <NeButton v-else-if="list.length" kind="tertiary" size="sm" @click="setAll(true)">{{
          t('common.select_all')
        }}</NeButton>
      </div>
      <NeInlineNotification
        v-if="tooMany"
        kind="error"
        :title="t('agents.destinations.too_many', { max: MAX_EXTENSIONS })"
      />
      <p v-if="!visible.length" class="text-tertiary-neutral py-6 text-center">
        {{ t('ne_combobox.no_options_label') }}
      </p>
      <ul v-else class="divide-divider -mt-2 divide-y">
        <li v-for="item in visible" :key="item.id" class="flex flex-col gap-3 py-4">
          <NeCheckbox
            :id="'dest-' + item.id"
            :model-value="item.id in map"
            :label="item.name"
            @update:model-value="toggle(item.id, $event)"
            ><template #description>{{
              t(
                tab === 'queues'
                  ? 'agents.destinations.queue_number'
                  : 'agents.destinations.extension_number',
                { number: item.number },
              )
            }}</template></NeCheckbox
          >
          <div v-if="item.id in map" class="ml-7">
            <NeTextInput
              v-model="map[item.id]"
              :label="t('agents.destinations.routing_description')"
              optional
              :optional-label="t('common.optional')"
              :placeholder="t('agents.destinations.routing_placeholder')"
              maxlength="500"
            />
          </div>
        </li>
      </ul>
      <hr class="my-2" />
      <div class="flex justify-end gap-3">
        <NeButton kind="tertiary" size="lg" @click="emit('close')">
          {{ t('common.cancel') }}
        </NeButton>
        <NeButton kind="primary" size="lg" :disabled="tooMany" @click="emit('save', draft)">
          {{ t('common.save') }}
        </NeButton>
      </div>
    </div>
  </NeSideDrawer>
</template>
