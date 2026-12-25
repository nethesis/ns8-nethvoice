//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { computed, nextTick, ref, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorCode, errorDetails } from '@/lib/agents/api'
import {
  advancedFields,
  firstInvalid,
  formField,
  newDraft,
  newExternal,
  validateAgent,
  type FieldErrors,
  type Step,
} from '@/lib/agents/agentForm'
import type { Agent, Catalog, CleverAiConfiguration, Draft } from '@/lib/agents/types'

export function useAgentForm(catalog: Ref<Catalog | undefined>) {
  const { t, te } = useI18n()
  const name = ref('')
  const agentType = ref<string>('basic_voice')
  const draft = ref<Draft>(newDraft(undefined, 'basic_voice'))
  const external = ref<CleverAiConfiguration>(newExternal())
  const errors = ref<FieldErrors>({})
  const advancedOpen = ref(false)
  const isExternal = computed(() => agentType.value === 'cleverai')
  const configuration = computed(() => (isExternal.value ? external.value : draft.value))
  const binding = computed(() => configuration.value.provider_binding_id)
  const snapshot = () => JSON.stringify({ name: name.value, draft: configuration.value })
  const baseline = ref('')
  const dirty = computed(() => !!baseline.value && snapshot() !== baseline.value)
  function markSaved() {
    baseline.value = snapshot()
  }
  function reset(type: string) {
    agentType.value = type
    name.value = ''
    draft.value = newDraft(catalog.value, type)
    external.value = newExternal()
    errors.value = {}
    advancedOpen.value = false
  }
  function load(agent: Agent) {
    name.value = agent.name
    agentType.value = agent.agent_type || 'basic_voice'
    if ('execution' in agent.draft) external.value = JSON.parse(JSON.stringify(agent.draft))
    else draft.value = JSON.parse(JSON.stringify(agent.draft))
    markSaved()
  }
  function validate(publishing: boolean, steps?: Step[]) {
    errors.value = validateAgent(
      {
        type: agentType.value,
        name: name.value,
        draft: draft.value,
        external: external.value,
        assistants: catalog.value?.consultation_assistants || [],
      },
      publishing,
      t,
      steps,
    )
    if (advancedFields.some((key) => errors.value[key])) advancedOpen.value = true
    return !Object.keys(errors.value).length
  }
  function serverError(error: unknown): string | undefined {
    const reported = errorDetails(error).field
    const field = formField(typeof reported === 'string' ? reported : undefined)
    if (!field) return undefined
    const code = errorCode(error)
    const key =
      [
        'agents.agent_editor.field_errors.' + code + '_' + field,
        'agents.agent_editor.field_errors.' + code,
        'agents.error.' + code,
      ].find((item) => te(item)) || 'agents.agent_editor.field_errors.invalid_field'
    errors.value = { ...errors.value, [field]: t(key) }
    if (advancedFields.includes(field)) advancedOpen.value = true
    return field
  }
  function errorMessage(error: unknown) {
    const code = errorCode(error)
    const key = ['agents.agent_editor.server_errors.' + code, 'agents.error.' + code].find((item) =>
      te(item),
    )
    return t(key || 'agents.error.request_failed')
  }
  function clearError(key: string) {
    if (errors.value[key]) errors.value = { ...errors.value, [key]: '' }
  }
  async function focusFirstError(root?: HTMLElement | null) {
    const key = firstInvalid(errors.value)
    if (!key) return
    await nextTick()
    const container = (root || document).querySelector<HTMLElement>(`[data-field="${key}"]`)
    if (!container) return
    container.scrollIntoView({ block: 'center' })
    container
      .querySelector<HTMLElement>(
        'input:not([type=hidden]):not([disabled]), textarea, button:not([disabled])',
      )
      ?.focus({ preventScroll: true })
  }
  return {
    name,
    agentType,
    draft,
    external,
    errors,
    advancedOpen,
    isExternal,
    configuration,
    binding,
    snapshot,
    baseline,
    dirty,
    markSaved,
    reset,
    load,
    validate,
    serverError,
    errorMessage,
    clearError,
    focusFirstError,
  }
}
export type AgentForm = ReturnType<typeof useAgentForm>
