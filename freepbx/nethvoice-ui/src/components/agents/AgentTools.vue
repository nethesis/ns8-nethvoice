<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  NeBadgeV2,
  NeButton,
  NeInlineNotification,
  NeMultiselectCombobox,
  NeRadioSelection,
  NeTextInput,
} from '@nethesis/vue-components'
import { faListCheck } from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { useI18n } from 'vue-i18n'
import { useLoadError } from '@/composables/agents/useLoadError'
import { useDestinations } from '@/composables/agents/useDestinations'
import AppToggle from '@/components/agents/AppToggle.vue'
import TransferToPeople from '@/components/agents/TransferToPeople.vue'
import ReadOnlyField from '@/components/common/ReadOnlyField.vue'
import ReadOnlyListField from '@/components/common/ReadOnlyListField.vue'
import DestinationsDrawer, {
  type DestinationSelection,
} from '@/components/agents/DestinationsDrawer.vue'
import type { AgentForm } from '@/composables/agents/useAgentForm'
import type {
  Agent,
  Catalog,
  ConfigurationValue,
  DescriptionOverride,
  ToolBinding,
} from '@/lib/agents/types'
const props = defineProps<{
  form: AgentForm
  mode: 'create' | 'edit'
  catalog?: Catalog
  agents?: Agent[]
  readOnly?: boolean
}>()
const { t } = useI18n()
const loadError = useLoadError()
const form = props.form
const extensions = useDestinations('extension')
const queues = useDestinations('queue')
const bindings = computed(() => form.draft.value.tool_bindings)
const transfer = computed(() => bindings.value.find((b) => b.tool_id === 'pbx.transfer'))
const hangup = computed(() => bindings.value.find((b) => b.tool_id === 'telephony.hangup'))
function update(toolId: string, patch: Partial<ToolBinding>) {
  form.draft.value.tool_bindings = bindings.value.map((binding) =>
    binding.tool_id === toolId ? { ...binding, ...patch } : binding,
  )
}
function configure(toolId: string, config: Record<string, ConfigurationValue>) {
  const binding = bindings.value.find((b) => b.tool_id === toolId)
  if (binding) update(toolId, { config: { ...binding.config, ...config } })
}
const list = (value: ConfigurationValue | undefined) =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
const config = computed(() => transfer.value?.config || {})
const permittedExtensions = computed(() =>
  config.value.extensions_enabled === true ? list(config.value.extension_allowlist) : [],
)
const permittedQueues = computed(() =>
  config.value.queues_enabled === true ? list(config.value.queue_allowlist) : [],
)
const unavailable = computed(() =>
  extensions.data.value
    ? permittedExtensions.value.filter((id) => !extensions.data.value?.some((e) => e.id === id))
    : [],
)
const descriptions = computed(() => (config.value.descriptions || []) as DescriptionOverride[])
function label(id: string, inventory: { id: string; name: string }[]) {
  const item = inventory.find((i) => i.id === id)
  return (item ? item.name + ' ' : '') + '(' + id.split(':')[1] + ')'
}
function badges(ids: string[], inventory: { id: string; name: string }[]) {
  const names = ids.map((id) => label(id, inventory))
  return names.length > 6
    ? [...names.slice(0, 6), t('agents.destinations.more', { count: names.length - 6 })]
    : names
}
const extensionBadges = computed(() =>
  badges(
    permittedExtensions.value.filter((id) => !unavailable.value.includes(id)),
    extensions.data.value || [],
  ),
)
const queueBadges = computed(() => badges(permittedQueues.value, queues.data.value || []))
const clearDestinations = () => form.clearError('destinations')
function toggleTransfer(value: boolean) {
  clearDestinations()
  form.clearError('lookback')
  update('pbx.transfer', { enabled: value })
}
const queueOptions = computed(() =>
  (queues.data.value || []).map((item) => ({
    id: item.id,
    label: item.name,
    description: t('agents.destinations.queue_number', { number: item.number }),
  })),
)
const extensionOptions = computed(() =>
  (extensions.data.value || []).map((item) => ({
    id: item.id,
    label: item.name,
    description: t('agents.destinations.extension_number', { number: item.number }),
  })),
)
const selectedQueues = computed(() =>
  queueOptions.value.filter((o) => permittedQueues.value.includes(o.id)),
)
const selectedExtensions = computed(() =>
  extensionOptions.value.filter((o) => permittedExtensions.value.includes(o.id)),
)
function selectQueues(items: { id: string }[]) {
  clearDestinations()
  const ids = items.map((item) => item.id)
  configure('pbx.transfer', {
    queues_enabled: ids.length > 0,
    queue_allowlist: ids,
  })
}
function selectExtensions(items: { id: string }[]) {
  clearDestinations()
  const ids = items.map((item) => item.id)
  configure('pbx.transfer', {
    extensions_enabled: ids.length > 0,
    extension_allowlist: ids,
  })
}
const drawer = ref(false)
const selection = computed<DestinationSelection>(() => {
  const text = (id: string) =>
    descriptions.value.find((d) => d.destination_id === id)?.description || ''
  return {
    extensions: Object.fromEntries(
      permittedExtensions.value
        .filter((id) => !unavailable.value.includes(id))
        .map((id) => [id, text(id)]),
    ),
    queues: Object.fromEntries(permittedQueues.value.map((id) => [id, text(id)])),
  }
})
function saveDestinations(value: DestinationSelection) {
  clearDestinations()
  const chosenExtensions = (extensions.data.value || [])
    .map((e) => e.id)
    .filter((id) => id in value.extensions)
  const chosenQueues = Object.keys(value.queues)
  configure('pbx.transfer', {
    extensions_enabled: chosenExtensions.length > 0,
    extension_allowlist: chosenExtensions,
    queues_enabled: chosenQueues.length > 0,
    queue_allowlist: chosenQueues,
    descriptions: Object.entries({ ...value.extensions, ...value.queues })
      .filter(([, text]) => text.trim())
      .map(([destination_id, description]) => ({
        destination_id,
        description: description.trim(),
      })),
  })
  drawer.value = false
}
const excluded = computed(() => list(config.value.recent_caller_denylist))
const restricted = ref(excluded.value.length > 0)
const scope = computed({
  get: () => (restricted.value ? 'except' : 'all'),
  set: (value: string) => {
    restricted.value = value === 'except'
    if (!restricted.value && excluded.value.length)
      configure('pbx.transfer', { recent_caller_denylist: [] })
  },
})
const callbackOptions = computed(() =>
  (extensions.data.value || []).map((e) => ({
    id: e.id,
    label: e.name + ' (' + e.number + ')',
  })),
)
const excludedOptions = computed(() =>
  excluded.value.map((id) => ({
    id,
    label: callbackOptions.value.find((o) => o.id === id)?.label || id.split(':')[1],
  })),
)
function exclude(items: { id: string }[]) {
  configure('pbx.transfer', {
    recent_caller_denylist: items.map((item) => item.id),
  })
}
function number(key: string, value: string) {
  const goodbye = key === 'playback_timeout_seconds'
  form.clearError(goodbye ? 'goodbye' : 'lookback')
  configure(goodbye ? 'telephony.hangup' : 'pbx.transfer', {
    [key]: Number(value),
  })
}
const recentOn = computed(
  () => !!transfer.value?.enabled && config.value.recent_callers_enabled === true,
)
const multiselectLabels = computed(() => ({
  noResultsLabel: t('ne_combobox.no_results'),
  noOptionsLabel: t('ne_combobox.no_options_label'),
  userInputLabel: t('ne_combobox.user_input_label'),
  optionalLabel: t('common.optional'),
  limitedOptionsLabel: t('ne_combobox.limited_options_label'),
}))

const enabledText = (value: boolean) => t(value ? 'common.enabled' : 'common.disabled')
const queueNames = computed(() =>
  permittedQueues.value.map((id) => label(id, queues.data.value || [])),
)
const extensionNames = computed(() =>
  permittedExtensions.value.map((id) => label(id, extensions.data.value || [])),
)

function toggleRecent(value: boolean) {
  form.clearError('lookback')
  configure('pbx.transfer', { recent_callers_enabled: value })
}

function toggleHangup(value: boolean) {
  form.clearError('goodbye')
  update('telephony.hangup', { enabled: value })
}
</script>
<template>
  <div v-if="readOnly" class="flex flex-col gap-6">
    <template v-if="transfer">
      <ReadOnlyField
        :value="enabledText(transfer.enabled)"
        :label="t('agents.agent_tools.transfer')"
      />
      <template v-if="transfer.enabled">
        <ReadOnlyListField :values="queueNames" :label="t('agents.destinations.queues')" />
        <ReadOnlyListField :values="extensionNames" :label="t('agents.destinations.extensions')" />
        <TransferToPeople :form="form" :catalog="catalog" :agents="agents" read-only />
      </template>
      <ReadOnlyField :value="enabledText(recentOn)" :label="t('agents.agent_tools.recent')" />
      <template v-if="recentOn">
        <ReadOnlyField
          :value="String(config.recent_caller_lookback_days ?? '')"
          :label="t('agents.agent_tools.lookback')"
        />
        <ReadOnlyListField
          :values="excludedOptions.map((item) => item.label)"
          :label="t('agents.destination_picker.recent_caller_denylist')"
        />
      </template>
    </template>
    <template v-if="hangup">
      <ReadOnlyField
        :value="enabledText(hangup.enabled)"
        :label="t('agents.agent_tools.end_call')"
      />
      <ReadOnlyField
        v-if="hangup.enabled"
        :value="String(hangup.config.playback_timeout_seconds ?? '')"
        :label="t('agents.agent_tools.goodbye')"
      />
    </template>
  </div>
  <div v-else class="flex flex-col gap-8">
    <div v-if="transfer" data-tool="transfer" data-field="destinations" class="flex flex-col gap-6">
      <AppToggle
        :model-value="transfer.enabled"
        :label="t('agents.agent_tools.transfer')"
        :tip="t('agents.agent_editor.transfer_tip')"
        @update:model-value="toggleTransfer"
      />
      <template v-if="transfer.enabled">
        <template v-if="mode === 'create'">
          <NeMultiselectCombobox
            :model-value="selectedQueues"
            :options="queueOptions"
            :label="t('agents.destinations.queues')"
            :placeholder="t('agents.agent_editor.select_queues')"
            :invalid-message="form.errors.value.destinations"
            :max-options-shown="50"
            v-bind="multiselectLabels"
            @update:model-value="selectQueues"
          />
          <NeMultiselectCombobox
            :model-value="selectedExtensions"
            :options="extensionOptions"
            :label="t('agents.destinations.extensions')"
            :placeholder="t('agents.agent_editor.select_extensions')"
            :helper-text="t('agents.agent_editor.routing_later')"
            :max-options-shown="50"
            v-bind="multiselectLabels"
            @update:model-value="selectExtensions"
          />
        </template>
        <div v-else>
          <div
            :class="[
              'bg-elevation-1 rounded-lg border p-4',
              form.errors.value.destinations
                ? 'border-rose-500 dark:border-rose-400'
                : 'border-gray-200 dark:border-gray-700',
            ]"
          >
            <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
              <span class="text-primary-neutral font-medium">{{
                t('agents.destinations.permitted')
              }}</span>
              <NeButton
                kind="secondary"
                size="sm"
                :disabled="!extensions.data.value || !queues.data.value"
                :loading="extensions.isLoading.value || queues.isLoading.value"
                @click="drawer = true"
                ><template #prefix
                  ><FontAwesomeIcon :icon="faListCheck" aria-hidden="true" /></template
                >{{ t('agents.destinations.manage') }}</NeButton
              >
            </div>
            <dl class="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-2">
              <dt class="text-tertiary-neutral">{{ t('agents.destinations.queues') }}</dt>
              <dd class="flex flex-wrap items-center gap-1.5">
                <span v-if="!queueBadges.length">{{ t('agents.destinations.none') }}</span>
                <NeBadgeV2 v-for="badge in queueBadges" :key="badge" kind="gray">{{
                  badge
                }}</NeBadgeV2>
              </dd>
              <dt class="text-tertiary-neutral">{{ t('agents.destinations.extensions') }}</dt>
              <dd class="flex flex-wrap items-center gap-1.5">
                <span v-if="!extensionBadges.length">{{ t('agents.destinations.none') }}</span>
                <NeBadgeV2 v-for="badge in extensionBadges" :key="badge" kind="gray">{{
                  badge
                }}</NeBadgeV2>
              </dd>
            </dl>
            <NeInlineNotification
              v-if="unavailable.length"
              class="mt-4"
              kind="warning"
              :title="t('agents.destinations.unavailable', unavailable.length)"
              :description="t('agents.destinations.unavailable_help')"
            />
          </div>
          <p v-if="form.errors.value.destinations" class="text-danger mt-2 text-sm">
            {{ form.errors.value.destinations }}
          </p>
        </div>
        <NeInlineNotification
          v-if="extensions.status.value === 'error' || queues.status.value === 'error'"
          kind="error"
          :title="loadError(extensions.error.value, queues.error.value)"
        />
        <TransferToPeople :form="form" :catalog="catalog" :agents="agents" />
      </template>
    </div>
    <div v-if="transfer" data-tool="recent" class="flex flex-col gap-6">
      <AppToggle
        :model-value="recentOn"
        :label="t('agents.agent_tools.recent')"
        :tip="t('agents.agent_editor.recent_tip')"
        :helper-text="t('agents.agent_editor.recent_requires')"
        :disabled="!transfer.enabled"
        @update:model-value="toggleRecent"
      />
      <div v-if="recentOn" data-field="lookback" class="max-w-xs">
        <NeTextInput
          :model-value="String(config.recent_caller_lookback_days ?? '')"
          :label="t('agents.agent_tools.lookback')"
          :placeholder="t('agents.agent_editor.lookback_placeholder')"
          :helper-text="t('agents.agent_tools.lookback_help')"
          type="number"
          min="1"
          max="90"
          :invalid-message="form.errors.value.lookback"
          @update:model-value="number('recent_caller_lookback_days', $event)"
        />
      </div>
      <div v-if="recentOn && mode === 'edit'" class="flex max-w-xl flex-col gap-6">
        <NeRadioSelection
          v-model="scope"
          name="recentScope"
          :label="t('agents.destination_scope.recent_caller_denylist.label')"
          :options="[
            {
              id: 'all',
              label: t('agents.destination_scope.recent_caller_denylist.all'),
            },
            {
              id: 'except',
              label: t('agents.destination_scope.recent_caller_denylist.except'),
            },
          ]"
        />
        <NeMultiselectCombobox
          v-if="restricted"
          :model-value="excludedOptions"
          :options="callbackOptions"
          :label="t('agents.destination_picker.recent_caller_denylist')"
          :placeholder="t('agents.destination_picker_placeholder')"
          :max-options-shown="50"
          v-bind="multiselectLabels"
          @update:model-value="exclude"
        />
      </div>
    </div>
    <div v-if="hangup" data-tool="hangup" class="flex flex-col gap-6">
      <AppToggle
        :model-value="hangup.enabled"
        :label="t('agents.agent_tools.end_call')"
        :tip="t('agents.agent_tools.end_call_help')"
        @update:model-value="toggleHangup"
      />
      <div v-if="hangup.enabled" data-field="goodbye" class="max-w-xs">
        <NeTextInput
          :model-value="String(hangup.config.playback_timeout_seconds ?? '')"
          :label="t('agents.agent_tools.goodbye')"
          :placeholder="t('agents.agent_editor.goodbye_placeholder')"
          :helper-text="t('agents.agent_tools.goodbye_help')"
          type="number"
          min="1"
          max="10"
          :invalid-message="form.errors.value.goodbye"
          @update:model-value="number('playback_timeout_seconds', $event)"
        />
      </div>
    </div>
  </div>
  <DestinationsDrawer
    v-if="mode === 'edit' && !readOnly"
    :is-shown="drawer"
    :selection="selection"
    :extensions="extensions.data.value || []"
    :queues="queues.data.value || []"
    @close="drawer = false"
    @save="saveDestinations"
  />
</template>
