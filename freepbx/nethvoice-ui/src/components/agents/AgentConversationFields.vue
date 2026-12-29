<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NeTextArea, NeTextInput } from '@nethesis/vue-components'
import ConversationSettings from '@/components/agents/ConversationSettings.vue'
import ReadOnlyField from '@/components/common/ReadOnlyField.vue'
import type { AgentForm } from '@/composables/agents/useAgentForm'
import type { ProviderCheck } from '@/lib/agents/credentials'
import type { Trunk } from '@/lib/agents/types'
const props = defineProps<{
  form: AgentForm
  trunks: Trunk[] | undefined
  sipLab: boolean
  readOnly?: boolean
}>()
const emit = defineEmits<{ check: [value: ProviderCheck] }>()
const { t } = useI18n()
const form = props.form
const binding = computed(() =>
  props.trunks?.find((item) => item.binding_id === form.draft.value.provider_binding_id),
)

const consultation = computed(() => form.agentType.value === 'consultation')
function setChatModel(value: string) {
  form.draft.value.chat_model = String(value).trim() || null
  form.clearError('chat_model')
}
</script>
<template>
  <div v-if="readOnly" class="flex flex-col gap-6">
    <ConversationSettings
      :model-value="form.draft.value.conversation"
      :advanced-open="false"
      :binding="binding"
      :sip-lab="sipLab"
      read-only
    />
    <NeTextArea
      :model-value="form.draft.value.conversation.greeting"
      :label="t('agents.greeting')"
      :rows="3"
      readonly
    />
    <NeTextArea
      :model-value="form.draft.value.conversation.instructions"
      :label="t('agents.instructions')"
      :rows="8"
      readonly
    />
    <ReadOnlyField
      v-if="form.agentType.value === 'consultation'"
      :value="form.draft.value.chat_model || ''"
      :label="t('agents.agent_editor.chat_model')"
    />
  </div>
  <div v-else class="flex flex-col gap-6">
    <ConversationSettings
      v-model="form.draft.value.conversation"
      v-model:advanced-open="form.advancedOpen.value"
      :binding="binding"
      :errors="form.errors.value"
      :sip-lab="sipLab"
      @clear-error="form.clearError"
      @check="emit('check', $event)"
    />
    <div data-field="greeting">
      <NeTextArea
        v-model="form.draft.value.conversation.greeting"
        :label="t('agents.greeting')"
        optional
        :optional-label="t('common.optional')"
        :helper-text="
          t(
            consultation
              ? 'agents.agent_editor.consultation_greeting_help'
              : 'agents.agent_editor.greeting_help',
          )
        "
        :rows="3"
        maxlength="4096"
        :invalid-message="form.errors.value.greeting"
        @update:model-value="form.clearError('greeting')"
      />
    </div>
    <div data-field="instructions">
      <NeTextArea
        v-model="form.draft.value.conversation.instructions"
        :label="t('agents.instructions')"
        :helper-text="
          t(
            consultation
              ? 'agents.agent_editor.consultation_instructions_help'
              : 'agents.agent_form.instructions_help',
          )
        "
        :rows="8"
        maxlength="32768"
        :invalid-message="form.errors.value.instructions"
        @update:model-value="form.clearError('instructions')"
      />
    </div>
    <div v-if="form.agentType.value === 'consultation'" data-field="chat_model">
      <NeTextInput
        :model-value="form.draft.value.chat_model || ''"
        :label="t('agents.agent_editor.chat_model')"
        optional
        :optional-label="t('common.optional')"
        :placeholder="t('agents.agent_editor.chat_model_placeholder')"
        :helper-text="t('agents.agent_editor.chat_model_help')"
        maxlength="128"
        :invalid-message="form.errors.value.chat_model"
        @update:model-value="setChatModel"
      />
    </div>
  </div>
</template>
