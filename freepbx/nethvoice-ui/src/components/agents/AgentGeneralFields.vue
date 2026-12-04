<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NeInlineNotification, NeTextInput } from '@nethesis/vue-components'
import { PROVIDER_NAMES } from '@/lib/agents/trunks'
import FieldCombobox from '@/components/agents/FieldCombobox.vue'
import ReadOnlyField from '@/components/common/ReadOnlyField.vue'
import type { AgentForm } from '@/composables/agents/useAgentForm'
import type { Catalog, Trunk } from '@/lib/agents/types'
const props = defineProps<{
  form: AgentForm
  mode: 'create' | 'edit'
  trunks: Trunk[] | undefined
  catalog?: Catalog
  types?: string[]
  readOnly?: boolean
}>()
const emit = defineEmits<{ type: [value: string]; createTrunk: [] }>()
const { t } = useI18n()
const form = props.form
const compatible = computed(() =>
  (props.trunks || []).filter((item) => (item.provider === 'cleverai') === form.isExternal.value),
)
const trunkOptions = computed(() =>
  compatible.value.map((item) => ({
    id: item.binding_id,
    label: item.name,
    description: PROVIDER_NAMES[item.provider] || item.provider,
  })),
)
const typeOptions = computed(() =>
  (props.types || []).map((id) => ({
    id,
    label: t('agents.agent_types.' + id),
    description: t('agents.agent_editor.type_help.' + id),
  })),
)
function chooseLanguage(value: string) {
  const conversation = form.draft.value.conversation
  if (!value || value === conversation.language) return
  conversation.language = value
  form.clearError('language')
}
const languageOptions = computed(() => {
  const options = props.catalog?.languages || []
  const selected = form.draft.value.conversation.language
  return options.some((item) => item.id === selected)
    ? options
    : [...options, { id: selected, label: selected }]
})
const trunkName = computed(
  () =>
    compatible.value.find(
      (item) => item.binding_id === form.configuration.value.provider_binding_id,
    )?.name ||
    form.configuration.value.provider_binding_id ||
    t('agents.not_selected'),
)
const languageName = computed(() => {
  const selected = form.draft.value.conversation.language
  return languageOptions.value.find((item) => item.id === selected)?.label || selected
})
function chooseTrunk(value: string) {
  const id = value || null
  if (id === form.configuration.value.provider_binding_id) return
  form.clearError('trunk')
  if (form.isExternal.value) {
    form.external.value.provider_binding_id = id
    return
  }
  const draft = form.draft.value
  draft.provider_binding_id = id
  draft.conversation.model = null
  draft.conversation.options = null
  draft.conversation.voice = ''
}

function setDuration(value: string) {
  form.draft.value.max_call_duration_seconds = Number(value)
  form.clearError('duration')
}
</script>
<template>
  <div v-if="readOnly" class="flex flex-col gap-6">
    <ReadOnlyField
      :value="t('agents.agent_types.' + form.agentType.value)"
      :label="t('agents.agent_type')"
    />
    <ReadOnlyField :value="form.name.value" :label="t('common.name')" />
    <ReadOnlyField :value="trunkName" :label="t('agents.trunk')" />
    <template v-if="!form.isExternal.value">
      <ReadOnlyField :value="languageName" :label="t('agents.default_language')" />
      <ReadOnlyField
        :value="String(form.draft.value.max_call_duration_seconds)"
        :label="t('agents.max_duration')"
      />
    </template>
  </div>
  <div v-else class="flex flex-col gap-6">
    <FieldCombobox
      v-if="mode === 'create'"
      :model-value="form.agentType.value"
      :label="t('agents.agent_type')"
      :options="typeOptions"
      @update:model-value="$event && emit('type', $event)"
    />
    <NeTextInput
      v-else
      :label="t('agents.agent_type')"
      :model-value="t('agents.agent_types.' + form.agentType.value)"
      readonly
      :helper-text="t('agents.agent_editor.type_locked')"
    />
    <div data-field="name">
      <NeTextInput
        v-model="form.name.value"
        :label="t('common.name')"
        :placeholder="t('agents.agent_form.name_placeholder')"
        maxlength="100"
        :invalid-message="form.errors.value.name"
        @update:model-value="form.clearError('name')"
      />
    </div>
    <NeInlineNotification
      v-if="trunks && !compatible.length"
      kind="info"
      :title="t('agents.agent_form.no_trunks')"
      :description="
        t(
          form.isExternal.value
            ? 'agents.agent_editor.no_trunks_external_help'
            : 'agents.agent_editor.no_trunks_help',
        )
      "
      :primary-button-label="mode === 'edit' ? t('agents.new_trunk') : undefined"
      @primary-click="emit('createTrunk')"
    />
    <div data-field="trunk">
      <FieldCombobox
        :model-value="form.configuration.value.provider_binding_id || ''"
        :label="t('agents.trunk')"
        :options="trunkOptions"
        :placeholder="t('agents.agent_form.trunk_placeholder')"
        :disabled="!compatible.length"
        :helper-text="t('agents.agent_editor.trunk_help')"
        :invalid-message="form.errors.value.trunk"
        @update:model-value="chooseTrunk"
      />
    </div>
    <template v-if="!form.isExternal.value">
      <div data-field="language">
        <FieldCombobox
          :model-value="form.draft.value.conversation.language"
          :label="t('agents.default_language')"
          :options="languageOptions"
          :helper-text="t('agents.agent_form.language_help')"
          :invalid-message="form.errors.value.language"
          @update:model-value="chooseLanguage"
        />
      </div>
      <div data-field="duration">
        <NeTextInput
          :model-value="String(form.draft.value.max_call_duration_seconds)"
          :label="t('agents.max_duration')"
          :placeholder="t('agents.agent_editor.duration_placeholder')"
          :helper-text="t('agents.agent_form.duration_help')"
          type="number"
          min="30"
          max="3600"
          :invalid-message="form.errors.value.duration"
          @update:model-value="setDuration"
        />
      </div>
    </template>
  </div>
</template>
