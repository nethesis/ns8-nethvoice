<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { useRoute, useRouter, onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { useQueryCache } from '@pinia/colada'
import {
  NeBadgeV2,
  NeButton,
  NeInlineNotification,
  NeModal,
  NeSkeleton,
  NeTextInput,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCheck, faFloppyDisk, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { useI18n } from 'vue-i18n'
import { useLoadError } from '@/composables/agents/useLoadError'
import { useAgentForm } from '@/composables/agents/useAgentForm'
import { useSessionRecovery } from '@/composables/agents/useSessionRecovery'
import { useAgentsNotify } from '@/composables/agents/useNotify'
import { request, errorCode } from '@/lib/agents/api'
import { agentStatus } from '@/lib/agents/agentStatus'
import { changesOverlap, clone, mergeChanges, savedState } from '@/lib/agents/agentForm'
import { publishHandoff } from '@/lib/agents/handoff'
import {
  AGENT_DESTINATIONS_KEY,
  AGENT_PROFILES_KEY,
  AGENTS_CATALOG_KEY,
  agentProfileKey,
  useAgentProfile,
  useAgentProfiles,
  useAgentsCatalog,
  useAgentTrunks,
} from '@/queries/agents/agents'
import PageHeader from '@/components/agents/PageHeader.vue'
import PageBreadcrumb from '@/components/common/PageBreadcrumb.vue'
import SettingsSection from '@/components/agents/SettingsSection.vue'
import AgentGeneralFields from '@/components/agents/AgentGeneralFields.vue'
import AgentConversationFields from '@/components/agents/AgentConversationFields.vue'
import AgentTools from '@/components/agents/AgentTools.vue'
import AppToggle from '@/components/agents/AppToggle.vue'
import AppExpandable from '@/components/agents/AppExpandable.vue'
import TrunkDrawer from '@/components/agents/TrunkDrawer.vue'
import StatusBadge from '@/components/agents/StatusBadge.vue'
import UnsavedChangesModal from '@/components/agents/UnsavedChangesModal.vue'
import ConflictModal from '@/components/agents/ConflictModal.vue'
import ReadOnlyField from '@/components/common/ReadOnlyField.vue'
import ReadOnlyNotice from '@/components/common/ReadOnlyNotice.vue'
import { AGENTS_SECTION } from '@/lib/permissions/permissions'
import { useSectionReadOnly } from '@/queries/permissions/me'
import type { ProviderCheck } from '@/lib/agents/credentials'
import type { Agent, CleverAiConfiguration, Draft, Trunk } from '@/lib/agents/types'
const AGENTS_LIST = { name: 'agents', params: { tab: 'agents' } }
const { t } = useI18n()
const readOnly = useSectionReadOnly(AGENTS_SECTION)
const loadError = useLoadError()
const notify = useAgentsNotify()
const route = useRoute(),
  router = useRouter(),
  queryCache = useQueryCache()
const id = computed(() => String(route.params.id || ''))
const { state: agentState, refetch: refetchAgent } = useAgentProfile(() => id.value)
const { state: catalogState } = useAgentsCatalog()
const { state: trunksState } = useAgentTrunks()
const { state: agentsState } = useAgentProfiles()
const catalogData = computed(() => catalogState.value.data)
const trunkItems = computed(() => trunksState.value.data?.items)
const form = useAgentForm(catalogData)
const record = ref<Agent>()
const fallbackExtension = computed(
  () => record.value?.published?.fallback_destination_id?.match(/^extension:([0-9]{1,20})$/)?.[1],
)
const external = form.isExternal
const internal = computed(() => form.agentType.value === 'consultation')
const sipLab = computed(() => catalogData.value?.sip_lab_enabled === true)
const root = ref<HTMLElement>()
const troubleshooting = ref(false)
watch(
  () => !!form.errors.value.retention,
  (value) => {
    if (value) troubleshooting.value = true
  },
)
const failure = ref<{ title: string; description: string }>()
const loadFailure = computed(() => {
  const errors = [agentState.value, catalogState.value, trunksState.value]
    .filter((state) => state.status === 'error')
    .map((state) => state.error)
  return errors.length ? loadError(...errors) : ''
})

function accept(value: Agent) {
  const current = record.value
  if (
    value.fallback_extension_registered === undefined &&
    current?.agent_id === value.agent_id &&
    current.published?.fallback_destination_id === value.published?.fallback_destination_id
  ) {
    value = {
      ...value,
      fallback_extension_registered: current.fallback_extension_registered,
    }
  }
  record.value = value
  form.load(value)
  queryCache.setQueryData(agentProfileKey(value.agent_id), value)
}

const recovery = useSessionRecovery({
  path: () => route.path,
  hasChanges: () => form.dirty.value,
  snapshot: () => ({
    revision: record.value?.revision ?? 0,
    type: form.agentType.value,
    name: form.name.value,
    draft: form.configuration.value,
  }),
})
function recoverDraft() {
  if (readOnly.value) return
  const saved = recovery.recover()
  if (!saved) return
  form.name.value = String(saved.name ?? '')
  if (form.isExternal.value) form.external.value = saved.draft as CleverAiConfiguration
  else form.draft.value = saved.draft as Draft
}
function warnUnload(event: BeforeUnloadEvent) {
  if (form.dirty.value) {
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
watch(
  () => agentState.value.data,
  (value) => {
    if (
      value &&
      value.agent_id === id.value &&
      (!record.value ||
        record.value.agent_id !== value.agent_id ||
        (!form.dirty.value && value.revision > record.value.revision))
    ) {
      accept(value)
      recoverDraft()
      showHandoff()
    }
  },
  { immediate: true },
)

const status = computed(() => (record.value ? agentStatus(record.value) : 'draft'))
const published = computed(() => record.value?.workflow_version || 0)
const draftVersion = computed(() => record.value?.draft_version ?? published.value + 1)
const subtitle = computed(() => {
  if (external.value) return t('agents.agent_editor.clever_ai_help')
  if (status.value === 'draft')
    return t('agents.agent_form.not_published', { draft: draftVersion.value })
  if (status.value === 'modified')
    return t('agents.agent_form.modified', {
      published: published.value,
      draft: draftVersion.value,
    })
  if (!published.value) return t('agents.agent_form.not_published', { draft: draftVersion.value })
  return t('agents.agent_form.published', { published: published.value })
})
const footer = computed(() => {
  if (form.dirty.value) return t('agents.unsaved_hint')
  if (external.value || !record.value) return ''
  const parts: string[] = []
  if (status.value !== 'published' && status.value !== 'pending')
    parts.push(t('agents.agent_form.draft_version', { draft: draftVersion.value }))
  parts.push(
    published.value
      ? t('agents.agent_form.published_version', { published: published.value })
      : t('agents.agent_form.unpublished'),
  )
  return parts.join(' · ')
})
const saving = ref<'' | 'draft' | 'publish'>('')
const providerCheck = ref<ProviderCheck>('ok')
const BLOCKING_CHECKS: Partial<Record<ProviderCheck, string>> = {
  checking: 'agents.agent_editor.publish_check.checking',
  rejected: 'agents.agent_editor.publish_check.rejected',
  model_unavailable: 'agents.agent_editor.publish_check.model_unavailable',
  voice_unavailable: 'agents.agent_editor.publish_check.voice_unavailable',
}
const publishBlock = computed(() => {
  const key = !external.value && BLOCKING_CHECKS[providerCheck.value]
  return key ? t(key) : ''
})
const confirmingUnverified = ref(false)
const canPublish = computed(
  () =>
    !external.value &&
    !saving.value &&
    !publishBlock.value &&
    (form.dirty.value ||
      !record.value?.workflow_version ||
      (record.value.draft_version != null &&
        record.value.draft_version !== record.value.workflow_version)),
)

const errorText = (error: unknown) => form.errorMessage(error)
async function showFieldErrors() {
  await form.focusFirstError(root.value)
}
async function handleFailure(
  error: unknown,
  action: 'draft' | 'publish',
): Promise<Agent | undefined> {
  const code = errorCode(error)
  if (code === 'authentication_required' || recovery.signedOut()) {
    return
  }
  if (code === 'revision_conflict') {
    try {
      const { profile: theirs } = await request<{ profile: Agent }>(
        'GET',
        '/profiles/' + encodeURIComponent(id.value),
      )
      conflictAction = action
      if (
        !merging &&
        record.value &&
        !changesOverlap(savedState(record.value), mine(), savedState(theirs))
      )
        return theirs
      conflict.value = theirs
    } catch (reload) {
      failure.value = {
        title: t('agents.agent_editor.cannot_save'),
        description: errorText(reload),
      }
    }
    return
  }
  if (form.serverError(error)) {
    await showFieldErrors()
    return
  }
  failure.value = {
    title: t(
      action === 'publish'
        ? 'agents.agent_editor.cannot_publish'
        : 'agents.agent_editor.cannot_save',
    ),
    description: errorText(error),
  }
  await nextTick()
  root.value?.scrollIntoView({ block: 'start' })
}
async function persist(): Promise<Agent> {
  const sent = form.snapshot()
  const { profile: value } = await request<{ profile: Agent }>(
    'PUT',
    '/profiles/' + encodeURIComponent(id.value),
    {
      profile: {
        name: form.name.value.trim(),
        draft: form.configuration.value,
      },
      expected_revision: record.value?.revision || 0,
    },
  )
  const edited = form.snapshot() !== sent
  const name = form.name.value
  const configuration = clone(form.configuration.value)
  accept(value)
  if (edited) {
    form.name.value = name
    if (form.isExternal.value) form.external.value = configuration as CleverAiConfiguration
    else form.draft.value = configuration as Draft
  }
  return value
}
async function refreshLists() {
  await queryCache.invalidateQueries({ key: [...AGENT_DESTINATIONS_KEY] })
  await queryCache.invalidateQueries({ key: [...AGENT_PROFILES_KEY] })
  await queryCache.invalidateQueries({ key: [...AGENTS_CATALOG_KEY] })
}
async function save(): Promise<boolean> {
  let theirs: Agent | undefined
  if (saving.value || readOnly.value) return false
  failure.value = undefined
  if (!form.validate(false)) {
    await showFieldErrors()
    return false
  }
  saving.value = 'draft'
  try {
    await persist()
    await refreshLists()
    notify(
      t(external.value ? 'agents.agent_saved' : 'agents.draft_saved'),
      t(external.value ? 'agents.agent_saved_help' : 'agents.agent_editor.draft_saved_help', {
        name: form.name.value.trim(),
      }),
    )
    return true
  } catch (error) {
    theirs = await handleFailure(error, 'draft')
  } finally {
    saving.value = ''
  }
  return theirs ? mergeAndRetry(theirs) : false
}
async function publish(confirmed = false) {
  if (saving.value || readOnly.value || !canPublish.value) return
  failure.value = undefined
  if (!form.validate(true)) {
    await showFieldErrors()
    return
  }
  if (!confirmed && providerCheck.value === 'unreachable') {
    confirmingUnverified.value = true
    return
  }
  confirmingUnverified.value = false
  saving.value = 'publish'
  let theirs: Agent | undefined
  try {
    if (!record.value) return
    let value = record.value
    if (form.dirty.value) value = await persist()
    value = (
      await request<{ profile: Agent }>(
        'POST',
        '/profiles/' + encodeURIComponent(value.agent_id) + '/publish',
        { expected_revision: value.revision },
      )
    ).profile
    accept(value)
    await refreshLists()
    notify(
      t('agents.agent_published'),
      t('agents.agent_published_help', { name: form.name.value.trim() }),
    )
    await router.push(AGENTS_LIST)
  } catch (error) {
    theirs = await handleFailure(error, 'publish')
  } finally {
    saving.value = ''
  }
  if (theirs) await mergeAndRetry(theirs)
}

const conflict = ref<Agent>()
let conflictAction: 'draft' | 'publish' = 'draft'
let merging = false
const mine = () => ({
  name: form.name.value,
  draft: clone(form.configuration.value),
})
async function keepMine(theirs = conflict.value): Promise<boolean> {
  if (!theirs || !record.value) return false
  const merged = mergeChanges(savedState(record.value), mine(), savedState(theirs)) as {
    name: string
    draft: Draft | CleverAiConfiguration
  }
  conflict.value = undefined
  accept(theirs)
  form.name.value = merged.name
  if (form.isExternal.value) form.external.value = merged.draft as CleverAiConfiguration
  else form.draft.value = merged.draft as Draft
  if (conflictAction === 'publish') {
    await publish(true)
    return true
  }
  return save()
}
async function mergeAndRetry(theirs: Agent) {
  merging = true
  try {
    return await keepMine(theirs)
  } finally {
    merging = false
  }
}
function discardMine() {
  const theirs = conflict.value
  conflict.value = undefined
  if (!theirs) return
  accept(theirs)
  form.errors.value = {}
  notify(t('agents.conflict_dialog.loaded'), t('agents.conflict_dialog.loaded_help'))
}

const leaving = ref(false)
let leaveResolve: ((value: boolean) => void) | undefined
function confirmLeave(): Promise<boolean> | boolean {
  if (!form.dirty.value || recovery.signedOut()) return true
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
async function saveAndLeave() {
  leaving.value = false
  const saved = await save()
  resolveLeave(saved)
}
onBeforeRouteLeave(() => confirmLeave())
onBeforeRouteUpdate((to, from) => to.path === from.path || confirmLeave())
const goBack = () => router.push(AGENTS_LIST)

function showHandoff() {
  const handoff = publishHandoff.value
  if (!handoff || handoff.agentId !== record.value?.agent_id) return
  publishHandoff.value = null
  if (form.serverError(handoff.error)) void showFieldErrors()
  else
    failure.value = {
      title: t('agents.agent_editor.cannot_publish'),
      description: errorText(handoff.error) + ' ' + t('agents.agent_editor.saved_as_draft'),
    }
}

async function synchronize() {
  try {
    await request('POST', '/sync', { retry: true })
    accept(
      (await request<{ profile: Agent }>('GET', '/profiles/' + encodeURIComponent(id.value)))
        .profile,
    )
  } catch (error) {
    failure.value = {
      title: t('agents.agent_editor.cannot_synchronize'),
      description: errorText(error),
    }
  }
}
const trunkDrawer = ref(false)
function trunkCreated(trunk: Trunk) {
  if ((trunk.provider === 'cleverai') === external.value) {
    if (external.value) form.external.value.provider_binding_id = trunk.binding_id
    else form.draft.value.provider_binding_id = trunk.binding_id
  }
}
const debug = computed(() => form.draft.value.debug)
const loading = computed(() => agentState.value.status === 'pending')

function setRetention(value: string) {
  debug.value.retention_hours = Number(value)
  form.clearError('retention')
}
</script>
<template>
  <div ref="root" class="pb-40 sm:pb-28">
    <PageBreadcrumb
      :section="t('agents.tab_agents')"
      :to="AGENTS_LIST"
      :current="record?.name"
      :loading="loading"
    />
    <PageHeader :title="record ? record.name : ''" :description="record ? subtitle : undefined">
      <template v-if="record" #badges>
        <NeBadgeV2 v-if="record.kind === 'builtin'" kind="gray" size="xs">
          {{ t('agents.builtin') }}
        </NeBadgeV2>
        <StatusBadge :status="status" />
      </template>
    </PageHeader>
    <div v-if="loading" class="flex max-w-2xl flex-col gap-6">
      <NeSkeleton size="lg" class="w-64" />
      <NeSkeleton :lines="10" />
    </div>
    <NeInlineNotification
      v-if="loadFailure"
      kind="error"
      :title="loadFailure"
      :primary-button-label="t('common.retry')"
      class="mb-6"
      @primary-click="refetchAgent()"
    />
    <ReadOnlyNotice v-if="readOnly && record" class="mb-8 max-w-2xl" />
    <form v-if="record" class="flex max-w-2xl flex-col gap-10" novalidate @submit.prevent="save">
      <NeInlineNotification
        v-if="failure"
        kind="error"
        :title="failure.title"
        :description="failure.description"
      />
      <NeInlineNotification
        v-if="record.sync_status !== 'synced' && (record.workflow_version || external)"
        :kind="record.sync_status === 'error' ? 'error' : 'warning'"
        :title="t('agents.sync.' + record.sync_status)"
        :primary-button-label="readOnly ? undefined : t('agents.retry_sync')"
        @primary-click="synchronize"
      />
      <NeInlineNotification
        v-if="status === 'modified'"
        kind="info"
        :title="t('agents.agent_form.draft_not_published')"
        :description="t('agents.agent_form.draft_not_published_help', { published: published })"
      />
      <NeInlineNotification
        v-if="fallbackExtension && record.fallback_extension_registered === false"
        kind="warning"
        :title="t('agents.agent_editor.fallback_unregistered')"
        :description="
          t('agents.agent_editor.fallback_unregistered_help', {
            extension: fallbackExtension,
          })
        "
      />
      <NeInlineNotification
        v-if="fallbackExtension && record.fallback_extension_registered === null"
        kind="info"
        :title="t('agents.agent_editor.fallback_registration_unavailable')"
        :description="
          t('agents.agent_editor.fallback_registration_unavailable_help', {
            extension: fallbackExtension,
          })
        "
      />
      <SettingsSection
        :title="t('agents.general_settings')"
        :description="t('agents.general_settings_help')"
      >
        <AgentGeneralFields
          :form="form"
          mode="edit"
          :trunks="trunkItems"
          :catalog="catalogData"
          :read-only="readOnly"
          @create-trunk="trunkDrawer = true"
        />
      </SettingsSection>
      <SettingsSection
        v-if="!external"
        divider
        :title="t('agents.conversation_settings')"
        :description="
          t(
            internal
              ? 'agents.agent_editor.consultation_conversation_help'
              : 'agents.conversation_settings_help',
          )
        "
      >
        <AgentConversationFields
          :form="form"
          :trunks="trunkItems"
          :sip-lab="sipLab"
          :read-only="readOnly"
          @check="providerCheck = $event"
        />
      </SettingsSection>
      <SettingsSection
        v-if="form.agentType.value === 'basic_voice'"
        divider
        :title="t('agents.tools')"
        :description="t('agents.agent_editor.tools_help')"
      >
        <AgentTools
          :form="form"
          mode="edit"
          :catalog="catalogData"
          :agents="agentsState.data?.items"
          :read-only="readOnly"
        />
      </SettingsSection>
      <section
        v-if="!external"
        class="border-t border-gray-200 pt-10 dark:border-gray-700"
        data-section="troubleshooting"
      >
        <AppExpandable v-model="troubleshooting" :label="t('agents.agent_editor.troubleshooting')">
          <div class="flex flex-col gap-6 pt-2">
            <p class="text-tertiary-neutral">{{ t('agents.agent_editor.troubleshooting_help') }}</p>
            <template v-if="readOnly">
              <ReadOnlyField
                :value="t(debug.transcription_enabled ? 'common.enabled' : 'common.disabled')"
                :label="t('agents.debug_transcription')"
              />
              <ReadOnlyField
                v-if="debug.transcription_enabled"
                :value="String(debug.retention_hours)"
                :label="t('agents.transcript_retention')"
              />
            </template>
            <AppToggle
              v-else
              v-model="debug.transcription_enabled"
              :label="t('agents.debug_transcription')"
              :tip="t('agents.agent_editor.transcription_tip')"
            />
            <div
              v-if="debug.transcription_enabled && !readOnly"
              data-field="retention"
              class="max-w-xs"
            >
              <NeTextInput
                :model-value="String(debug.retention_hours)"
                :label="t('agents.transcript_retention')"
                :placeholder="t('agents.agent_editor.retention_placeholder')"
                :helper-text="t('agents.agent_form.retention_help')"
                type="number"
                min="1"
                max="24"
                :invalid-message="form.errors.value.retention"
                @update:model-value="setRetention"
              />
            </div>
          </div>
        </AppExpandable>
      </section>
      <div
        class="bg-elevation-0 fixed right-0 bottom-0 left-0 z-10 border-t border-gray-200 px-4 py-4 sm:px-6 lg:left-75 lg:px-8 dark:border-gray-700"
      >
        <div class="flex max-w-2xl flex-wrap items-center justify-between gap-4">
          <div class="flex flex-col gap-1">
            <span class="text-tertiary-neutral" data-testid="agent-footer">{{ footer }}</span>
            <p
              v-if="publishBlock && !readOnly"
              id="publish-blocked"
              data-testid="publish-blocked"
              class="flex items-center gap-2 text-sm text-amber-700 dark:text-amber-500"
            >
              <FontAwesomeIcon
                :icon="faTriangleExclamation"
                class="size-4 shrink-0"
                aria-hidden="true"
              />
              {{ publishBlock }}
            </p>
          </div>
          <div v-if="readOnly" class="flex flex-wrap gap-3">
            <NeButton kind="primary" size="lg" @click="goBack">{{ t('common.close') }}</NeButton>
          </div>
          <div v-else class="flex flex-wrap gap-3">
            <NeButton kind="tertiary" :disabled="!!saving" size="lg" @click="goBack">{{
              t('common.cancel')
            }}</NeButton>
            <NeButton
              type="submit"
              size="lg"
              :kind="external ? 'primary' : 'secondary'"
              :loading="saving === 'draft'"
              :disabled="!!saving || !form.dirty.value"
              ><template #prefix
                ><FontAwesomeIcon
                  :icon="external ? faCheck : faFloppyDisk"
                  aria-hidden="true" /></template
              >{{ t(external ? 'agents.save_external' : 'agents.save_draft') }}</NeButton
            >
            <NeButton
              v-if="!external"
              kind="primary"
              size="lg"
              :loading="saving === 'publish'"
              :disabled="!!saving || !canPublish"
              :aria-describedby="publishBlock ? 'publish-blocked' : undefined"
              @click="publish()"
              ><template #prefix><FontAwesomeIcon :icon="faCheck" aria-hidden="true" /></template
              >{{ t('agents.publish') }}</NeButton
            >
          </div>
        </div>
      </div>
    </form>
    <TrunkDrawer
      v-if="!readOnly"
      :is-shown="trunkDrawer"
      @close="trunkDrawer = false"
      @saved="trunkCreated"
    />
    <UnsavedChangesModal
      :visible="leaving"
      :description="t('agents.unsaved_dialog.page_help')"
      :saving="saving === 'draft'"
      :no-draft="external"
      @cancel="resolveLeave(false)"
      @discard="resolveLeave(true)"
      @save="saveAndLeave"
    />
    <NeModal
      :visible="confirmingUnverified"
      kind="warning"
      :title="t('agents.agent_editor.publish_unverified.title')"
      :primary-label="t('agents.agent_editor.publish_unverified.confirm')"
      :primary-button-loading="saving === 'publish'"
      :primary-button-disabled="!!saving"
      :cancel-label="t('common.cancel')"
      :close-aria-label="t('common.close')"
      @primary-click="publish(true)"
      @close="confirmingUnverified = false"
    >
      <p>{{ t('agents.agent_editor.publish_unverified.description') }}</p>
    </NeModal>
    <ConflictModal
      :visible="!!conflict"
      :name="record?.name || ''"
      :saving="!!saving"
      @cancel="conflict = undefined"
      @discard="discardMine"
      @keep="keepMine"
    />
  </div>
</template>
