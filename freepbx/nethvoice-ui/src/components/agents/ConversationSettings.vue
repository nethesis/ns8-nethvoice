<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, watch } from 'vue'
import { useQuery } from '@pinia/colada'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { useI18n } from 'vue-i18n'
import {
  NeButton,
  NeTextArea,
  NeTextInput,
  NeInlineNotification,
  NeListbox,
} from '@nethesis/vue-components'
import { faArrowsRotate } from '@fortawesome/free-solid-svg-icons'
import FieldCombobox from '@/components/agents/FieldCombobox.vue'
import AppExpandable from '@/components/agents/AppExpandable.vue'
import ReadOnlyField from '@/components/common/ReadOnlyField.vue'
import { AGENTS_KEY, errorCode, request } from '@/lib/agents/api'
import {
  clearCredentialRejected,
  isCredentialRejection,
  markCredentialRejected,
  providerCheck,
  type ProviderCheck,
} from '@/lib/agents/credentials'
import type { ConversationModel, Draft, ModelCatalog, Trunk } from '@/lib/agents/types'
import { currentModel, LIVE } from '@/lib/agents/conversationModel'
const props = defineProps<{
  modelValue: Draft['conversation']
  binding?: Trunk
  errors?: Record<string, string>
  sipLab: boolean
  advancedOpen: boolean
  readOnly?: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [value: Draft['conversation']]
  'update:advancedOpen': [value: boolean]
  clearError: [key: string]
  check: [value: ProviderCheck]
}>()
const { t, te } = useI18n()
const {
  state: modelsState,
  asyncStatus: modelsAsyncStatus,
  refetch: refetchModels,
} = useQuery({
  key: () => [AGENTS_KEY, 'models', props.binding?.binding_id ?? '', props.binding?.revision ?? 0],
  enabled: () => !!props.binding && !props.readOnly,
  query: async ({ signal }) =>
    (
      await request<{ models: ModelCatalog }>(
        'POST',
        '/trunks/models',
        {
          provider: props.binding?.provider,
          binding_id: props.binding?.binding_id,
        },
        undefined,
        signal,
      )
    ).models,
  staleTime: 10_000,
})
const modelsData = computed(() => modelsState.value.data)
const modelsFetching = computed(() => modelsAsyncStatus.value === 'loading')
const usable = (item: ConversationModel) => props.sipLab || item.adapter === 'live'
const items = computed(() => (modelsData.value?.items || []).filter(usable))
const selected = computed(() =>
  items.value.find((item) => item.id === currentModel(props.modelValue.model)),
)
const { state: voicesState, refetch: refetchVoices } = useQuery({
  key: () => [AGENTS_KEY, 'voices', props.binding?.binding_id ?? '', props.modelValue.model ?? ''],
  enabled: () =>
    !!props.binding && !props.readOnly && selected.value?.voice_source === 'provider_api',
  query: async ({ signal }) =>
    (
      await request<{ voices: { items: { id: string; label: string }[] } }>(
        'GET',
        '/trunks/' + encodeURIComponent(props.binding?.binding_id ?? '') + '/voices',
        undefined,
        undefined,
        signal,
      )
    ).voices,
  staleTime: 10_000,
})
function hint(item: ConversationModel) {
  if (item.id === 'provider-default') return t('agents.agent_editor.model_hints.grok')
  const key = 'agents.agent_editor.model_hints.' + item.id.replace(/[^a-z0-9]/gi, '_')
  return te(key) ? t(key) : item.id
}
const modelOptions = computed(() => [
  ...(props.modelValue.model && !selected.value
    ? [
        {
          id: currentModel(props.modelValue.model),
          label:
            props.modelValue.model +
            (modelsData.value ? ' (' + t('agents.model_unavailable') + ')' : ''),
          disabled: true,
        },
      ]
    : []),
  ...items.value.map((item) => ({
    id: item.id,
    label: item.id === 'provider-default' ? t('agents.provider_managed_model') : item.label,
    description: hint(item),
  })),
])
const availableVoices = computed(() =>
  selected.value?.voice_source === 'provider_api'
    ? voicesState.value.data?.items || []
    : selected.value?.voices || [],
)
const voiceOptions = computed(() => [
  ...availableVoices.value,
  ...(props.modelValue.voice &&
  !availableVoices.value.some((item) => item.id === props.modelValue.voice)
    ? [
        {
          id: props.modelValue.voice,
          label: props.modelValue.voice + ' (' + t('agents.model_unavailable') + ')',
          disabled: true,
        },
      ]
    : []),
])
const modelHelper = computed(() => {
  if (modelsFetching.value) return t('agents.models_loading')
  if (modelsData.value && !items.value.length) return t('agents.models_empty')
  if (selected.value?.status === 'experimental') return t('agents.agent_editor.live_experimental')
  return ''
})
const savedUnavailable = computed(
  () => !!props.modelValue.model && !!modelsData.value && !selected.value,
)
const voiceAvailable = computed(
  () =>
    !props.modelValue.voice ||
    availableVoices.value.some((item) => item.id === props.modelValue.voice),
)
const check = computed<ProviderCheck>(() => {
  if (!props.binding || props.readOnly) return 'ok'
  return providerCheck({
    models: modelsState.value.status,
    modelsError:
      modelsState.value.status === 'error' ? errorCode(modelsState.value.error) : undefined,
    source: modelsData.value?.source,
    modelAvailable: !savedUnavailable.value,
    voices: selected.value?.voice_source === 'provider_api' ? voicesState.value.status : 'none',
    voiceAvailable: voiceAvailable.value,
  })
})
watch(check, (value) => emit('check', value), { immediate: true })
watch(
  () => [modelsState.value.status, props.binding] as const,
  ([status, binding]) => {
    if (!binding || props.readOnly) return
    if (status === 'error' && isCredentialRejection(errorCode(modelsState.value.error)))
      markCredentialRejected(binding)
    else if (
      status === 'success' &&
      ['provider_api', 'cached_provider_api'].includes(modelsData.value?.source ?? '')
    )
      clearCredentialRejected(binding.binding_id)
  },
  { immediate: true },
)
function chooseModel(value: string) {
  const item = items.value.find((item) => item.id === value)
  if (!item || value === currentModel(props.modelValue.model)) return
  emit('clearError', 'model')
  emit('update:modelValue', {
    ...props.modelValue,
    model: value,
    options: JSON.parse(JSON.stringify(item.defaults)),
    voice: item.voices.some((voice) => voice.id === props.modelValue.voice)
      ? props.modelValue.voice
      : '',
  })
}
watch(
  () => modelsData.value,
  (value) => {
    if (!value || !props.binding || props.modelValue.model !== null) return
    const preferred = items.value.find((item) => item.id === value.default_model)
      ? value.default_model
      : items.value.find((item) => item.id === LIVE)?.id
    if (preferred) chooseModel(preferred)
  },
  { immediate: true },
)
function chooseVoice(value: string) {
  if (value === props.modelValue.voice) return
  emit('clearError', 'voice')
  if (availableVoices.value.some((item) => item.id === value))
    emit('update:modelValue', { ...props.modelValue, voice: value })
}
const schema = computed(() => selected.value?.options_schema.properties || {})
function setOption(key: string, value: string | number) {
  if (value === props.modelValue.options?.[key]) return
  emit('clearError', key)
  const field = schema.value[key]
  if (field?.enum && (typeof value !== 'string' || !field.enum.includes(value))) return
  emit('update:modelValue', {
    ...props.modelValue,
    options: { ...props.modelValue.options, [key]: value },
  })
}
function choices(key: string) {
  const saved = props.modelValue.options?.[key]
  const available =
    key === 'backend_model'
      ? (modelsData.value?.backend_models || []).map((item) => ({
          id: item.id,
          label: item.label,
          description: item.id,
        }))
      : (schema.value[key]?.enum || []).map((id) => ({
          id,
          label: te(`agents.agent_editor.live_options.${key}.${id}`)
            ? t(`agents.agent_editor.live_options.${key}.${id}`)
            : id,
          description: te(`agents.agent_editor.live_options.${key}.${id}_help`)
            ? t(`agents.agent_editor.live_options.${key}.${id}_help`)
            : undefined,
        }))
  return [
    ...available,
    ...(typeof saved === 'string' && !available.some((item) => item.id === saved)
      ? [
          {
            id: saved,
            label: saved + ' (' + t('agents.model_unavailable') + ')',
            disabled: true,
          },
        ]
      : []),
  ]
}
const listKeys = computed(() =>
  ['reasoning_effort', 'verbosity', 'service_tier'].filter((key) => schema.value[key]?.enum),
)
const option = (key: string) => String(props.modelValue.options?.[key] ?? '')
const READ_ONLY_OPTIONS = [
  'backend_model',
  'reasoning_effort',
  'verbosity',
  'service_tier',
  'max_output_tokens',
]
const savedOptions = computed(() =>
  READ_ONLY_OPTIONS.filter((key) => {
    const value = props.modelValue.options?.[key]
    return value !== undefined && value !== null && value !== ''
  }),
)
const optionValue = (key: string) => {
  const value = option(key)
  return te(`agents.agent_editor.live_options.${key}.${value}`)
    ? t(`agents.agent_editor.live_options.${key}.${value}`)
    : value
}
const modelName = computed(() =>
  props.modelValue.model === 'provider-default'
    ? t('agents.provider_managed_model')
    : currentModel(props.modelValue.model) || t('agents.not_selected'),
)
</script>
<template>
  <div v-if="readOnly" class="flex flex-col gap-6">
    <ReadOnlyField :value="modelName" :label="t('agents.voice_model')" />
    <ReadOnlyField
      v-for="key in savedOptions"
      :key="key"
      :value="optionValue(key)"
      :label="t('agents.agent_editor.live.' + key)"
    />
    <NeTextArea
      v-if="option('backend_instructions')"
      :model-value="option('backend_instructions')"
      :label="t('agents.agent_editor.live.backend_instructions')"
      :rows="5"
      readonly
    />
    <ReadOnlyField
      :value="modelValue.voice || t('agents.not_selected')"
      :label="t('agents.voice_name')"
    />
  </div>
  <NeInlineNotification
    v-else-if="!binding"
    kind="info"
    :title="t('agents.agent_editor.select_trunk_title')"
    :description="t('agents.agent_editor.select_trunk_help')"
  />
  <div v-else class="flex flex-col gap-6" :aria-busy="modelsFetching">
    <div data-field="model">
      <FieldCombobox
        :model-value="currentModel(modelValue.model) || ''"
        :label="t('agents.voice_model')"
        :invalid-message="errors?.model"
        :options="modelOptions"
        :placeholder="t('agents.model_help.placeholder')"
        :helper-text="modelHelper"
        :disabled="modelsState.status === 'pending' || modelsData?.selection === 'provider_managed'"
        @update:model-value="chooseModel"
      />
      <div class="mt-2 -ml-2.5 flex flex-wrap items-center gap-2">
        <NeButton :loading="modelsFetching" kind="tertiary" size="sm" @click="refetchModels()"
          ><template #prefix><FontAwesomeIcon :icon="faArrowsRotate" aria-hidden="true" /></template
          >{{ t('agents.refresh_models') }}</NeButton
        ><NeButton
          v-if="voicesState.status === 'error'"
          kind="tertiary"
          size="sm"
          @click="refetchVoices()"
          >{{ t('common.retry') }}</NeButton
        >
      </div>
      <p v-if="modelsData" class="text-tertiary-neutral mt-1 text-sm">
        {{ t('agents.model_sources.' + modelsData.source) }}
      </p>
      <AppExpandable
        v-if="selected && Object.keys(schema).length"
        class="mt-4"
        data-testid="advanced-settings"
        :label="t('agents.agent_editor.advanced_settings_of', { model: selected.label })"
        :model-value="advancedOpen"
        @update:model-value="emit('update:advancedOpen', $event)"
      >
        <div class="mt-4 flex flex-col gap-6">
          <div v-if="schema.backend_model" data-field="backend_model">
            <FieldCombobox
              :model-value="option('backend_model')"
              :label="t('agents.agent_editor.live.backend_model')"
              :options="choices('backend_model')"
              :invalid-message="errors?.backend_model"
              @update:model-value="setOption('backend_model', $event)"
            />
          </div>
          <div v-for="key in listKeys" :key="key" :data-field="key">
            <NeListbox
              :model-value="option(key)"
              :label="t('agents.agent_editor.live.' + key)"
              :options="choices(key)"
              :invalid-message="errors?.[key]"
              :no-options-label="t('ne_combobox.no_options_label')"
              :optional-label="t('common.optional')"
              @update:model-value="setOption(key, String($event))"
            />
          </div>
          <div v-if="schema.max_output_tokens" data-field="max_output_tokens">
            <NeTextInput
              :model-value="option('max_output_tokens')"
              :label="t('agents.agent_editor.live.max_output_tokens')"
              :placeholder="t('agents.agent_editor.live.max_output_tokens_placeholder')"
              type="number"
              :min="schema.max_output_tokens.minimum"
              :max="schema.max_output_tokens.maximum"
              :invalid-message="errors?.max_output_tokens"
              @update:model-value="setOption('max_output_tokens', Number($event))"
            />
          </div>
          <div v-if="schema.backend_instructions" data-field="backend_instructions">
            <NeTextArea
              :model-value="option('backend_instructions')"
              :label="t('agents.agent_editor.live.backend_instructions')"
              :maxlength="schema.backend_instructions.maxLength"
              :rows="5"
              :invalid-message="errors?.backend_instructions"
              @update:model-value="setOption('backend_instructions', $event)"
            />
          </div>
        </div>
      </AppExpandable>
    </div>
    <NeInlineNotification
      v-if="modelsState.status === 'error'"
      kind="error"
      :title="t('agents.models_discovery_failed')"
    />
    <NeInlineNotification
      v-if="savedUnavailable"
      kind="warning"
      :title="
        t(
          sipLab || currentModel(modelValue.model) === LIVE
            ? 'agents.saved_model_unavailable'
            : 'agents.agent_editor.sip_model_unavailable',
        )
      "
    />
    <div data-field="voice">
      <FieldCombobox
        :model-value="modelValue.voice"
        :label="t('agents.voice_name')"
        :invalid-message="errors?.voice"
        :options="voiceOptions"
        :placeholder="t('agents.voice_placeholder')"
        :disabled="
          !selected ||
          (selected.voice_source === 'provider_api' && voicesState.status === 'pending')
        "
        @update:model-value="chooseVoice"
      />
    </div>
    <NeInlineNotification
      v-if="voicesState.status === 'error'"
      kind="error"
      :title="t('agents.voice_catalog_error')"
    />
  </div>
</template>
