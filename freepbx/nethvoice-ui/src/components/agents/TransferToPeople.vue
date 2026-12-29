<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { NeCheckbox, NeInlineNotification, NeRadioSelection } from '@nethesis/vue-components'
import FieldCombobox from '@/components/agents/FieldCombobox.vue'
import ReadOnlyField from '@/components/common/ReadOnlyField.vue'
import ReadOnlyListField from '@/components/common/ReadOnlyListField.vue'
import type { AgentForm } from '@/composables/agents/useAgentForm'
import type { Agent, Catalog } from '@/lib/agents/types'
import { isLiveModel } from '@/lib/agents/conversationModel'
const props = defineProps<{
  form: AgentForm
  catalog?: Catalog
  agents?: Agent[]
  readOnly?: boolean
}>()
const { t } = useI18n()
const router = useRouter()
const form = props.form
const assistants = computed(() => props.catalog?.consultation_assistants || [])
const consultation = computed(() => form.draft.value.consultation)
const mode = computed(() => consultation.value?.mode || 'direct')
const selected = computed(() => consultation.value?.assistant_id || '')
const known = computed(() => assistants.value.find((item) => item.agent_id === selected.value))
const unpublished = computed(() =>
  (props.agents || []).find((item) => item.agent_type === 'consultation' && !item.workflow_version),
)
const chatModelMissing = computed(() => {
  if (known.value?.model) return !known.value.chat_model && !isLiveModel(known.value.model)
  const published = props.agents?.find((item) => item.agent_id === selected.value)?.published
  return !!published && !published.chat_model && !isLiveModel(published.conversation?.model)
})
const chatDisabled = computed(() => props.catalog?.chat_enabled === false)
const chatDescription = computed(() => {
  if (chatDisabled.value) return t('agents.agent_editor.consultation.chat_disabled')
  if (chatModelMissing.value)
    return t('agents.agent_editor.consultation.chat_needs_model', {
      name: known.value?.name,
    })
  return t('agents.agent_editor.consultation.chat_help')
})
function setMode(value: string) {
  form.clearError('consultation')
  if (mode.value === value) return
  const draft = form.draft.value
  const attended = value === 'attended'
  draft.contract_version = 9
  draft.role = 'public'
  draft.chat_model = null
  draft.consultation = {
    mode: attended ? 'attended' : 'direct',
    phone: attended,
    chat: false,
    assistant_id: attended && assistants.value.length === 1 ? assistants.value[0].agent_id : null,
  }
  for (const binding of draft.tool_bindings)
    if (binding.tool_id === 'pbx.transfer') binding.tool_version = 3
}
function setAssistant(value: string) {
  if (!consultation.value || (value || null) === consultation.value.assistant_id) return
  form.clearError('consultation')
  consultation.value.assistant_id = value || null
}
function setChannel(key: 'phone' | 'chat', value: boolean) {
  form.clearError('consultation')
  if (consultation.value) consultation.value[key] = value
}
const assistantOptions = computed(() => [
  ...assistants.value.map((item) => ({ id: item.agent_id, label: item.name })),
  ...(selected.value && !known.value
    ? [
        {
          id: selected.value,
          label:
            (props.agents || []).find((a) => a.agent_id === selected.value)?.name ||
            selected.value + ' (' + t('agents.agent_editor.consultation.not_published') + ')',
          disabled: true,
        },
      ]
    : []),
])
const assistantName = computed(
  () =>
    assistantOptions.value.find((item) => item.id === selected.value)?.label ||
    t('agents.not_selected'),
)
const channels = computed(() => [
  ...(consultation.value?.phone ? [t('agents.agent_editor.consultation.phone')] : []),
  ...(consultation.value?.chat ? [t('agents.agent_editor.consultation.chat')] : []),
])
function openAssistant() {
  void router.push(
    unpublished.value
      ? { name: 'agent', params: { id: unpublished.value.agent_id } }
      : {
          name: 'agents',
          params: { tab: 'agents' },
          query: { create: 'consultation' },
        },
  )
}
</script>
<template>
  <div v-if="readOnly" class="flex flex-col gap-6" data-field="consultation">
    <ReadOnlyField
      :value="
        mode === 'attended'
          ? t('agents.agent_editor.consultation.attended')
          : t('agents.direct_transfer')
      "
      :label="t('agents.people_transfer_mode')"
    />
    <template v-if="mode === 'attended' && consultation">
      <ReadOnlyField :value="assistantName" :label="t('agents.internal_assistant')" />
      <ReadOnlyListField
        :values="channels"
        :label="t('agents.agent_editor.consultation.channels')"
      />
    </template>
  </div>
  <div v-else class="flex flex-col gap-6" data-field="consultation">
    <NeRadioSelection
      :model-value="mode"
      name="transferMode"
      :label="t('agents.people_transfer_mode')"
      :options="[
        {
          id: 'direct',
          label: t('agents.direct_transfer'),
          description: t('agents.agent_editor.consultation.direct_help'),
        },
        {
          id: 'attended',
          label: t('agents.agent_editor.consultation.attended'),
          description: t('agents.agent_editor.consultation.attended_help'),
        },
      ]"
      @update:model-value="setMode"
    />
    <div v-if="mode === 'attended' && consultation" class="ml-7 flex flex-col gap-6">
      <NeInlineNotification
        v-if="!assistants.length && !selected"
        kind="info"
        :title="t('agents.agent_editor.consultation.none_title')"
        :description="
          t(
            unpublished
              ? 'agents.agent_editor.consultation.unpublished_help'
              : 'agents.agent_editor.consultation.none_help',
            { name: unpublished?.name },
          )
        "
        :primary-button-label="
          t(
            unpublished
              ? 'agents.agent_editor.consultation.go_to_assistant'
              : 'agents.agent_editor.consultation.create_assistant',
          )
        "
        @primary-click="openAssistant"
      />
      <p v-else-if="assistants.length === 1 && known" class="text-tertiary-neutral">
        {{ t('agents.agent_editor.consultation.single', { name: known.name }) }}
      </p>
      <FieldCombobox
        v-else
        :model-value="selected"
        :label="t('agents.internal_assistant')"
        :options="assistantOptions"
        :placeholder="t('agents.agent_editor.consultation.assistant_placeholder')"
        :helper-text="t('agents.agent_editor.consultation.assistant_help')"
        @update:model-value="setAssistant"
      />
      <fieldset class="flex flex-col gap-3">
        <legend class="text-primary-neutral mb-2 text-sm font-medium">
          {{ t('agents.agent_editor.consultation.channels') }}
        </legend>
        <NeCheckbox
          id="consult-phone"
          :model-value="consultation.phone"
          :label="t('agents.agent_editor.consultation.phone')"
          @update:model-value="setChannel('phone', $event)"
        />
        <NeCheckbox
          id="consult-chat"
          :model-value="consultation.chat"
          :label="t('agents.agent_editor.consultation.chat')"
          :disabled="(chatDisabled || chatModelMissing) && !consultation.chat"
          @update:model-value="setChannel('chat', $event)"
          ><template #description>{{ chatDescription }}</template></NeCheckbox
        >
      </fieldset>
      <p v-if="form.errors.value.consultation" class="text-danger text-sm">
        {{ form.errors.value.consultation }}
      </p>
    </div>
  </div>
</template>
