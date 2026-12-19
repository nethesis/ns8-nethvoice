<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import {
  NeButton,
  NeHeading,
  NeInlineNotification,
  NeSideDrawer,
  NeSkeleton,
  NeStepper,
} from '@nethesis/vue-components'
import { faArrowLeft, faArrowRight } from '@fortawesome/free-solid-svg-icons'
import { useQueryCache } from '@pinia/colada'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { errorCode, request } from '@/lib/agents/api'
import { useAgentForm } from '@/composables/agents/useAgentForm'
import { useSessionRecovery } from '@/composables/agents/useSessionRecovery'
import { useAgentsNotify } from '@/composables/agents/useNotify'
import { AGENT_PROFILES_KEY, AGENTS_CATALOG_KEY, agentProfileKey } from '@/queries/agents/agents'
import { stepOf, stepsFor, firstInvalid } from '@/lib/agents/agentForm'
import { publishHandoff } from '@/lib/agents/handoff'
import AgentGeneralFields from '@/components/agents/AgentGeneralFields.vue'
import AgentConversationFields from '@/components/agents/AgentConversationFields.vue'
import AgentTools from '@/components/agents/AgentTools.vue'
import UnsavedChangesModal from '@/components/agents/UnsavedChangesModal.vue'
import type { Agent, Catalog, CleverAiConfiguration, Draft, Trunk } from '@/lib/agents/types'
const props = defineProps<{
  isShown: boolean
  initialType?: string
  catalog?: Catalog
  trunks?: Trunk[]
  agents?: Agent[]
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const router = useRouter()
const notify = useAgentsNotify()
const queryCache = useQueryCache()
const invalidateAgents = () => queryCache.invalidateQueries({ key: [...AGENT_PROFILES_KEY] })
const form = useAgentForm(computed(() => props.catalog))
const sipLab = computed(() => props.catalog?.sip_lab_enabled === true)
const types = computed(() =>
  ['basic_voice', 'consultation', 'cleverai'].filter(
    (id) =>
      (id !== 'cleverai' || sipLab.value) &&
      (!props.catalog?.agent_types || props.catalog.agent_types.some((item) => item.id === id)),
  ),
)
const steps = computed(() => stepsFor(form.agentType.value))
const step = ref(1)
const current = computed(() => steps.value[step.value - 1])
const last = computed(() => step.value >= steps.value.length)
const body = ref<HTMLElement>()
const saving = ref<'' | 'draft' | 'publish'>('')
const failure = ref('')
const uncertain = ref(false)

function compatibleTrunks() {
  return (props.trunks || []).filter(
    (item) => (item.provider === 'cleverai') === form.isExternal.value,
  )
}
function preselectTrunk() {
  const candidates = compatibleTrunks()
  if (candidates.length !== 1) return
  if (form.isExternal.value) form.external.value.provider_binding_id = candidates[0].binding_id
  else form.draft.value.provider_binding_id = candidates[0].binding_id
}
function start(type: string) {
  form.reset(types.value.includes(type) ? type : 'basic_voice')
  preselectTrunk()
  form.markSaved()
  step.value = 1
  failure.value = ''
  uncertain.value = false
}
function changeType(type: string) {
  if (type === form.agentType.value) return
  const name = form.name.value
  const binding = form.configuration.value.provider_binding_id
  const baseline = form.baseline.value
  form.reset(type)
  form.name.value = name
  const candidates = compatibleTrunks()
  if (candidates.some((item) => item.binding_id === binding)) {
    if (form.isExternal.value) form.external.value.provider_binding_id = binding
    else form.draft.value.provider_binding_id = binding
  } else preselectTrunk()
  form.baseline.value = baseline
}
watch(
  () => props.initialType,
  (type, previous) => {
    if (props.isShown && props.catalog && props.trunks && type && previous && type !== previous)
      start(type)
  },
)
watch(
  () => [props.isShown, !!props.catalog, !!props.trunks] as const,
  ([shown, catalog, trunks], previous) => {
    if (!shown || !catalog || !trunks) return
    if (previous && previous[0] && previous[1] && previous[2]) return
    start(props.initialType || 'basic_voice')
    recover()
  },
  { immediate: true },
)
const dirty = computed(() => form.dirty.value)

async function focusErrors() {
  const key = firstInvalid(form.errors.value)
  const target = key && stepOf(key)
  if (target && steps.value.includes(target)) step.value = steps.value.indexOf(target) + 1
  await nextTick()
  await form.focusFirstError(body.value)
}
async function next() {
  if (!form.validate(true, [current.value])) {
    await focusErrors()
    return
  }
  step.value++
  await showStep()
}
async function previous() {
  form.errors.value = {}
  if (step.value > 1) step.value--
  await showStep()
}
const heading = ref<HTMLElement>()
async function showStep() {
  await nextTick()
  body.value?.closest('.overflow-y-auto')?.scrollTo({ top: 0 })
  heading.value?.focus({ preventScroll: true })
}
const stepTitles: Record<string, string> = {
  general: 'agents.general_settings',
  conversation: 'agents.conversation_settings',
  tools: 'agents.tools',
}

const errorText = (error: unknown) => form.errorMessage(error)
let creating = false
async function create(): Promise<Agent> {
  creating = true
  try {
    const { profile } = await request<{ profile: Agent }>('POST', '/profiles', {
      profile: {
        name: form.name.value.trim(),
        draft: form.configuration.value,
      },
      expected_revision: 0,
    })
    return profile
  } catch (error) {
    if (errorCode(error) === 'request_uncertain') uncertain.value = true
    throw error
  } finally {
    creating = false
  }
}
async function handleFailure(error: unknown) {
  if (errorCode(error) === 'authentication_required' || recovery.signedOut()) {
    return
  }
  if (form.serverError(error)) {
    await focusErrors()
    return
  }
  failure.value = errorText(error)
}
function finish() {
  form.markSaved()
  emit('close')
}
async function saveDraft(fromDialog = false): Promise<boolean> {
  if (saving.value || uncertain.value) return false
  failure.value = ''
  if (!form.validate(false)) {
    await focusErrors()
    return false
  }
  saving.value = 'draft'
  try {
    const agent = await create()
    await invalidateAgents()
    const external = form.isExternal.value
    notify(
      t(external ? 'agents.agent_created' : 'agents.create_wizard.saved_as_draft'),
      t(external ? 'agents.agent_created_help' : 'agents.create_wizard.saved_as_draft_help', {
        name: agent.name,
      }),
    )
    form.markSaved()
    if (!fromDialog) emit('close')
    return true
  } catch (error) {
    await handleFailure(error)
    return false
  } finally {
    saving.value = ''
  }
}
async function publish() {
  if (saving.value || uncertain.value) return
  failure.value = ''
  if (form.isExternal.value) {
    await saveDraft()
    return
  }
  if (!form.validate(true)) {
    await focusErrors()
    return
  }
  saving.value = 'publish'
  let agent: Agent
  try {
    agent = await create()
  } catch (error) {
    saving.value = ''
    await handleFailure(error)
    return
  }
  try {
    const { profile: value } = await request<{ profile: Agent }>(
      'POST',
      '/profiles/' + encodeURIComponent(agent.agent_id) + '/publish',
      { expected_revision: agent.revision },
    )
    await invalidateAgents()
    await queryCache.invalidateQueries({ key: [...AGENTS_CATALOG_KEY] })
    notify(t('agents.agent_published'), t('agents.agent_published_help', { name: value.name }))
    finish()
  } catch (error) {
    await invalidateAgents()
    publishHandoff.value = { agentId: agent.agent_id, error }
    queryCache.setQueryData(agentProfileKey(agent.agent_id), agent)
    form.markSaved()
    notify(
      t('agents.create_wizard.saved_as_draft'),
      t('agents.create_wizard.publish_rejected_help', { name: agent.name }),
    )
    await router.replace({ name: 'agent', params: { id: agent.agent_id } })
  } finally {
    saving.value = ''
  }
}

const leaving = ref(false)
let leaveResolve: ((value: boolean) => void) | undefined
function confirmClose(): Promise<boolean> | boolean {
  if (!props.isShown || !dirty.value || uncertain.value || recovery.signedOut()) return true
  leaving.value = true
  return new Promise<boolean>((resolve) => {
    leaveResolve = resolve
  })
}
function resolveLeave(value: boolean) {
  leaving.value = false
  leaveResolve?.(value)
  leaveResolve = undefined
}
async function close() {
  if (saving.value) return
  if (await confirmClose()) {
    form.markSaved()
    emit('close')
  }
}
function discard() {
  form.markSaved()
  resolveLeave(true)
}
async function saveFromDialog() {
  leaving.value = false
  resolveLeave(await saveDraft(true))
}
defineExpose({ confirmClose })

const recovery = useSessionRecovery({
  path: () => 'create-agent',
  hasChanges: () => props.isShown && dirty.value,
  snapshot: () => ({
    type: form.agentType.value,
    name: form.name.value,
    draft: form.configuration.value,
    step: step.value,
    createUncertain: uncertain.value || creating,
  }),
})
function recover() {
  const saved = recovery.recover()
  if (!saved) return
  form.reset(String(saved.type))
  form.name.value = String(saved.name ?? '')
  if (form.isExternal.value) form.external.value = saved.draft as CleverAiConfiguration
  else form.draft.value = saved.draft as Draft
  step.value = Math.min(Number(saved.step) || 1, steps.value.length)
  uncertain.value = saved.createUncertain === true
}
function warnUnload(event: BeforeUnloadEvent) {
  if (props.isShown && dirty.value) {
    event.preventDefault()
    event.returnValue = ''
  }
}
onMounted(() => {
  window.addEventListener('beforeunload', warnUnload)
})
onUnmounted(() => {
  window.removeEventListener('beforeunload', warnUnload)
})
function openAgents() {
  form.markSaved()
  uncertain.value = false
  emit('close')
  void invalidateAgents()
}
</script>
<template>
  <NeSideDrawer
    :is-shown="isShown"
    :title="t('agents.new_agent')"
    :close-aria-label="t('shell.close_side_drawer')"
    @close="close"
  >
    <div ref="body" class="flex flex-col gap-8">
      <NeStepper
        v-if="steps.length > 1"
        :total-steps="steps.length"
        :current-step="step"
        :step-label="t('ne_stepper.step')"
      />
      <div
        v-if="steps.length > 1"
        ref="heading"
        tabindex="-1"
        data-testid="step-heading"
        class="-mb-2 outline-none"
      >
        <NeHeading tag="h5">{{ t(stepTitles[current]) }}</NeHeading>
      </div>
      <NeInlineNotification
        v-if="uncertain"
        kind="error"
        :title="t('agents.error.request_uncertain')"
        :description="t('agents.agent_form.create_uncertain_help')"
        :primary-button-label="t('agents.create_wizard.check_agents')"
        @primary-click="openAgents"
      />
      <NeInlineNotification
        v-else-if="failure"
        kind="error"
        :title="
          t(
            form.isExternal.value
              ? 'agents.create_wizard.cannot_create'
              : 'agents.agent_editor.cannot_publish',
          )
        "
        :description="failure"
      />
      <NeSkeleton v-if="!catalog || !trunks" :lines="8" />
      <AgentGeneralFields
        v-else-if="current === 'general'"
        :form="form"
        mode="create"
        :trunks="trunks"
        :catalog="catalog"
        :types="types"
        @type="changeType"
      />
      <AgentConversationFields
        v-else-if="current === 'conversation'"
        :form="form"
        :trunks="trunks"
        :sip-lab="sipLab"
      />
      <AgentTools
        v-else-if="current === 'tools'"
        :form="form"
        mode="create"
        :catalog="catalog"
        :agents="agents"
      />
      <hr />
      <div class="flex flex-wrap justify-end gap-3">
        <NeButton kind="tertiary" size="lg" :disabled="!!saving" @click="close">{{
          t('common.cancel')
        }}</NeButton>
        <NeButton
          v-if="!form.isExternal.value && catalog && trunks"
          kind="secondary"
          size="lg"
          :loading="saving === 'draft'"
          :disabled="!!saving || uncertain"
          data-testid="save-draft"
          @click="saveDraft()"
          >{{ t('agents.save_draft') }}</NeButton
        >
        <NeButton v-if="step > 1" kind="secondary" size="lg" :disabled="!!saving" @click="previous"
          ><template #prefix><FontAwesomeIcon :icon="faArrowLeft" aria-hidden="true" /></template
          >{{ t('common.previous') }}</NeButton
        >
        <NeButton v-if="!last" kind="primary" size="lg" :disabled="!!saving" @click="next"
          >{{ t('common.next')
          }}<template #suffix><FontAwesomeIcon :icon="faArrowRight" aria-hidden="true" /></template
        ></NeButton>
        <NeButton
          v-else
          kind="primary"
          size="lg"
          :loading="!!saving"
          :disabled="!!saving || uncertain"
          @click="publish"
          >{{ t(form.isExternal.value ? 'common.create' : 'agents.publish') }}</NeButton
        >
      </div>
    </div>
    <UnsavedChangesModal
      :visible="leaving"
      :description="t('agents.unsaved_dialog.create_help')"
      :saving="saving === 'draft'"
      :no-draft="form.isExternal.value"
      @cancel="resolveLeave(false)"
      @discard="discard"
      @save="saveFromDialog"
    />
  </NeSideDrawer>
</template>
