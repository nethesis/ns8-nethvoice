<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation, useQueryCache } from '@pinia/colada'
import {
  NeButton,
  NeDropdown,
  NeInlineNotification,
  NeModal,
  NeTable,
  NeTableBody,
  NeTableCell,
  NeTableHead,
  NeTableHeadCell,
  NeTableRow,
  type NeDropdownItem,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faArrowsRotate,
  faCirclePlus,
  faEye,
  faNetworkWired,
  faPenToSquare,
  faTrash,
} from '@fortawesome/free-solid-svg-icons'
import { request } from '@/lib/agents/api'
import { PROVIDER_NAMES } from '@/lib/agents/trunks'
import { credentialRejected } from '@/lib/agents/credentials'
import type { Trunk } from '@/lib/agents/types'
import {
  AGENT_TRUNKS_KEY,
  useAgentProfiles,
  useAgentsCatalog,
  useAgentTrunks,
} from '@/queries/agents/agents'
import { useLoadError } from '@/composables/agents/useLoadError'
import { useAgentsNotify } from '@/composables/agents/useNotify'
import { errorMessage } from '@/composables/agents/useTask'
import PageHeader from '@/components/agents/PageHeader.vue'
import AppEmptyState from '@/components/agents/AppEmptyState.vue'
import TrunkDrawer from '@/components/agents/TrunkDrawer.vue'
import StatusBadge from '@/components/agents/StatusBadge.vue'
import UpdatingTableContainer from '@/components/common/UpdatingTableContainer.vue'
import { isLiveModel } from '@/lib/agents/conversationModel'

const WEBHOOK_STATUSES: Record<string, string> = {
  configured: 'completed',
  verified: 'completed',
  manual: 'fallback',
  not_configured: 'fallback',
  needs_setup: 'fallback',
  recovery_required: 'failed',
}
const CONFIGURABLE_WEBHOOK_STATES = ['not_configured', 'needs_setup']

type WebhookCell = { label: string; status?: string; help?: string }

const { readOnly = false } = defineProps<{ readOnly?: boolean }>()

const { t, te } = useI18n()
const loadError = useLoadError()
const notify = useAgentsNotify()
const queryCache = useQueryCache()

const {
  state: trunksState,
  asyncStatus: trunksAsyncStatus,
  refetch: refetchTrunks,
} = useAgentTrunks()
const { state: catalogState } = useAgentsCatalog()
const { state: agentsState } = useAgentProfiles()

const trunks = computed(() => trunksState.value.data?.items ?? [])
const agents = computed(() => agentsState.value.data?.items ?? [])
const lab = computed(() => !!catalogState.value.data?.sip_lab_enabled)
const isLoading = computed(() => trunksState.value.status === 'pending')
const isEmpty = computed(() => trunksState.value.status === 'success' && !trunks.value.length)

const editing = ref<Trunk>()
const isShownDrawer = ref(false)
const removing = ref<Trunk>()
const isShownDeleteModal = ref(false)
const configuring = ref('')

function open(trunk?: Trunk) {
  editing.value = trunk
  isShownDrawer.value = true
}

function supportsWebhook(trunk: Trunk) {
  if (!lab.value || trunk.provider !== 'openai') {
    return false
  }
  const snapshots = agents.value
    .flatMap((agent) => [agent.draft, agent.published])
    .filter(
      (snapshot) =>
        snapshot?.provider_binding_id === trunk.binding_id &&
        'conversation' in snapshot &&
        snapshot.conversation.model !== null,
    )

  return (
    agentsState.value.status === 'success' &&
    (!snapshots.length ||
      snapshots.some(
        (snapshot) =>
          snapshot && 'conversation' in snapshot && !isLiveModel(snapshot.conversation.model),
      ))
  )
}

const webhookState = (trunk: Trunk) =>
  trunk.webhook_status || (trunk.webhook_secret_configured ? 'manual' : 'not_configured')

function webhookHelp(state: string) {
  if (state === 'manual') {
    return t('agents.trunks_page.webhook.manual_help')
  }
  return state === 'recovery_required' ? t('agents.error.webhook_secret_recovery_required') : ''
}

function webhookCell(trunk: Trunk): WebhookCell {
  if (trunk.provider === 'grok') {
    return { label: t('agents.trunks_page.webhook.manual_setup') }
  }

  if (trunk.provider === 'cleverai') {
    return { label: t('agents.trunks_page.webhook.external_setup') }
  }

  if (!trunk.openai_project_id || !supportsWebhook(trunk)) {
    return { label: t('agents.trunks_page.webhook.not_required') }
  }
  const state = webhookState(trunk)

  return {
    label: te(`agents.trunks_page.webhook.${state}`)
      ? t(`agents.trunks_page.webhook.${state}`)
      : state,
    status: WEBHOOK_STATUSES[state] ?? 'unknown',
    help: webhookHelp(state),
  }
}

const canConfigureWebhook = (trunk: Trunk) =>
  trunk.api_key_source !== 'missing' && CONFIGURABLE_WEBHOOK_STATES.includes(webhookState(trunk))

const users = (trunk: Trunk) =>
  agents.value.filter(
    (agent) =>
      agent.draft?.provider_binding_id === trunk.binding_id ||
      agent.published?.provider_binding_id === trunk.binding_id,
  )

const removingUsers = computed(() => (removing.value ? users(removing.value) : []))

const credentials = (trunk: Trunk) =>
  trunk.provider === 'cleverai'
    ? t('agents.credential_source.project')
    : t(`agents.credential_source.${trunk.api_key_source || 'stored'}`)

const invalidateTrunks = () => queryCache.invalidateQueries({ key: [...AGENT_TRUNKS_KEY] })

const {
  mutate: configureWebhook,
  isLoading: configuringWebhook,
  error: webhookError,
  reset: resetWebhook,
} = useMutation({
  mutation: (trunk: Trunk) => {
    configuring.value = trunk.binding_id
    return request('POST', `/trunks/${encodeURIComponent(trunk.binding_id)}/webhook`, {
      expected_revision: trunk.revision,
    })
  },
  onSuccess(_data, trunk) {
    notify(
      t('agents.webhook.configured_title'),
      t('agents.webhook.configured_help', { name: trunk.name }),
    )
  },
  onSettled() {
    configuring.value = ''
    invalidateTrunks()
  },
})

const {
  mutate: synchronize,
  isLoading: synchronizing,
  error: synchronizeError,
} = useMutation({
  mutation: () => request('POST', '/sync', { retry: true }),
  onSuccess() {
    notify(t('agents.success'))
  },
  onSettled() {
    invalidateTrunks()
  },
})

const {
  mutate: deleteTrunk,
  isLoading: deleting,
  error: deleteError,
  reset: resetDelete,
} = useMutation({
  mutation: (trunk: Trunk) =>
    request('DELETE', `/trunks/${encodeURIComponent(trunk.binding_id)}`, undefined, {
      expected_revision: trunk.revision,
    }),
  onSuccess(_data, trunk) {
    isShownDeleteModal.value = false
    notify(t('agents.trunk_deleted'), t('agents.trunk_deleted_help', { name: trunk.name }))
  },
  onSettled() {
    invalidateTrunks()
  },
})

function showDeleteModal(trunk: Trunk) {
  resetDelete()
  removing.value = trunk
  isShownDeleteModal.value = true
}

function closeDeleteModal() {
  if (!deleting.value) {
    isShownDeleteModal.value = false
  }
}

const menu = (trunk: Trunk): NeDropdownItem[] => [
  {
    id: 'delete',
    label: t('common.delete'),
    icon: faTrash,
    danger: true,
    action: () => showDeleteModal(trunk),
  },
]

function startWebhookConfiguration(trunk: Trunk) {
  resetWebhook()
  configureWebhook(trunk)
}

const describe = (error: unknown) => (error ? errorMessage(error, t, te) : '')
</script>

<template>
  <div>
    <PageHeader
      :description="lab ? t('agents.trunks_help') : t('agents.trunks_page.description_open_ai')"
    >
      <NeButton v-if="!isEmpty && !readOnly" kind="primary" size="lg" @click="open()">
        <template #prefix>
          <FontAwesomeIcon :icon="faCirclePlus" class="size-4" aria-hidden="true" />
        </template>
        {{ t('agents.new_trunk') }}
      </NeButton>
    </PageHeader>
    <div class="flex flex-col gap-6">
      <NeInlineNotification
        v-if="trunksState.status === 'error'"
        kind="error"
        :title="loadError(trunksState.error)"
        :primary-button-label="t('common.retry')"
        @primary-click="refetchTrunks()"
      />
      <NeInlineNotification
        v-if="synchronizeError"
        kind="error"
        :title="t('agents.agent_editor.cannot_synchronize')"
        :description="describe(synchronizeError)"
        class="max-w-3xl"
      />
      <NeInlineNotification
        v-if="webhookError"
        kind="error"
        :title="t('agents.webhook.failed_title')"
        :description="describe(webhookError)"
        class="max-w-3xl"
      />
      <AppEmptyState
        v-if="isEmpty"
        :title="t('agents.no_trunks')"
        :description="
          readOnly ? '' : lab ? t('agents.no_trunks_help') : t('agents.trunks_page.empty_open_ai')
        "
        :icon="faNetworkWired"
      >
        <NeButton v-if="!readOnly" kind="primary" size="lg" @click="open()">
          <template #prefix>
            <FontAwesomeIcon :icon="faCirclePlus" class="size-4" aria-hidden="true" />
          </template>
          {{ t('agents.new_trunk') }}
        </NeButton>
      </AppEmptyState>
      <UpdatingTableContainer
        v-else-if="trunksState.status !== 'error'"
        :updating="!isLoading && trunksAsyncStatus === 'loading'"
      >
        <NeTable
          :aria-label="t('agents.tab_trunks')"
          :loading="isLoading"
          :skeleton-columns="lab ? 7 : 6"
          :skeleton-rows="3"
          card-breakpoint="xl"
        >
          <NeTableHead>
            <NeTableHeadCell>{{ t('common.name') }}</NeTableHeadCell>
            <NeTableHeadCell>{{ t('agents.provider') }}</NeTableHeadCell>
            <NeTableHeadCell>{{ t('common.status') }}</NeTableHeadCell>
            <NeTableHeadCell>{{ t('agents.credentials') }}</NeTableHeadCell>
            <NeTableHeadCell v-if="lab">{{ t('agents.webhook.label') }}</NeTableHeadCell>
            <NeTableHeadCell>{{ t('agents.tab_agents') }}</NeTableHeadCell>
            <NeTableHeadCell>
              <span class="sr-only">{{ t('common.actions') }}</span>
            </NeTableHeadCell>
          </NeTableHead>
          <NeTableBody>
            <NeTableRow v-for="trunk in trunks" :key="trunk.binding_id">
              <NeTableCell :data-label="t('common.name')">
                <span class="wrap-anywhere">{{ trunk.name }}</span>
              </NeTableCell>
              <NeTableCell :data-label="t('agents.provider')">
                <span class="whitespace-nowrap">
                  {{ PROVIDER_NAMES[trunk.provider] || trunk.provider }}
                </span>
              </NeTableCell>
              <NeTableCell :data-label="t('common.status')">
                <div class="flex flex-col items-start gap-1">
                  <StatusBadge :status="trunk.sync_status" />
                  <NeButton
                    v-if="trunk.sync_status !== 'synced' && !readOnly"
                    kind="tertiary"
                    size="sm"
                    class="-ml-2.5 text-left"
                    :loading="synchronizing"
                    :disabled="synchronizing"
                    @click="synchronize()"
                  >
                    <template #prefix>
                      <FontAwesomeIcon :icon="faArrowsRotate" aria-hidden="true" />
                    </template>
                    {{ t('agents.retry_sync') }}
                  </NeButton>
                </div>
              </NeTableCell>
              <NeTableCell :data-label="t('agents.credentials')">
                <StatusBadge
                  v-if="trunk.provider !== 'cleverai' && trunk.api_key_source === 'missing'"
                  status="failed"
                  :label="credentials(trunk)"
                />
                <div
                  v-else-if="trunk.provider !== 'cleverai' && credentialRejected(trunk)"
                  class="flex flex-col items-start gap-1"
                  data-testid="credential-rejected"
                >
                  <StatusBadge status="failed" :label="t('agents.trunks_page.key_rejected')" />
                  <span class="text-tertiary-neutral max-w-xs text-sm">
                    {{ t('agents.trunks_page.key_rejected_help', { source: credentials(trunk) }) }}
                  </span>
                </div>
                <span v-else>{{ credentials(trunk) }}</span>
              </NeTableCell>
              <NeTableCell v-if="lab" :data-label="t('agents.webhook.label')">
                <div class="flex flex-col items-start gap-1">
                  <StatusBadge
                    v-if="webhookCell(trunk).status"
                    :status="webhookCell(trunk).status ?? ''"
                    :label="webhookCell(trunk).label"
                  />
                  <span v-else>{{ webhookCell(trunk).label }}</span>
                  <span
                    v-if="webhookCell(trunk).help"
                    class="text-tertiary-neutral max-w-xs text-sm"
                  >
                    {{ webhookCell(trunk).help }}
                  </span>
                  <NeButton
                    v-if="webhookCell(trunk).status && canConfigureWebhook(trunk) && !readOnly"
                    kind="tertiary"
                    size="sm"
                    class="-ml-2.5 whitespace-nowrap"
                    :loading="configuring === trunk.binding_id"
                    :disabled="configuringWebhook"
                    @click="startWebhookConfiguration(trunk)"
                  >
                    {{ t('agents.webhook.configure') }}
                  </NeButton>
                </div>
              </NeTableCell>
              <NeTableCell :data-label="t('agents.tab_agents')">
                {{ users(trunk).length }}
              </NeTableCell>
              <NeTableCell :data-label="t('common.actions')">
                <div v-if="readOnly" class="-ml-2.5 flex xl:ml-0 xl:justify-end">
                  <NeButton kind="tertiary" @click="open(trunk)">
                    <template #prefix>
                      <FontAwesomeIcon :icon="faEye" class="size-4" aria-hidden="true" />
                    </template>
                    {{ t('common.details') }}
                    <span class="sr-only">{{ trunk.name }}</span>
                  </NeButton>
                </div>
                <div v-else class="-ml-2.5 flex gap-2 xl:ml-0 xl:justify-end">
                  <NeButton kind="tertiary" @click="open(trunk)">
                    <template #prefix>
                      <FontAwesomeIcon :icon="faPenToSquare" class="size-4" aria-hidden="true" />
                    </template>
                    {{ t('common.edit') }}
                    <span class="sr-only">{{ trunk.name }}</span>
                  </NeButton>
                  <NeDropdown
                    :items="menu(trunk)"
                    :align-to-right="true"
                    :open-menu-aria-label="t('agents.open_trunk_menu', { name: trunk.name })"
                  />
                </div>
              </NeTableCell>
            </NeTableRow>
          </NeTableBody>
        </NeTable>
      </UpdatingTableContainer>
    </div>
    <TrunkDrawer
      :is-shown="isShownDrawer"
      :trunk="editing"
      :read-only="readOnly"
      @close="isShownDrawer = false"
    />
    <NeModal
      :visible="isShownDeleteModal"
      kind="warning"
      :title="t('agents.delete_trunk')"
      :primary-label="t('common.delete')"
      primary-button-kind="danger"
      :primary-button-loading="deleting"
      :primary-button-disabled="deleting || !!removingUsers.length"
      :cancel-label="t('common.cancel')"
      :close-aria-label="t('common.close')"
      @primary-click="removing && deleteTrunk(removing)"
      @close="closeDeleteModal"
    >
      <p>
        {{
          t(
            removingUsers.length
              ? 'agents.trunks_page.delete_in_use_help'
              : 'agents.trunks_page.delete_help',
            { name: removing?.name ?? '' },
          )
        }}
      </p>
      <NeInlineNotification
        v-if="removingUsers.length"
        data-testid="trunk-in-use"
        kind="warning"
        :description="
          t(
            'agents.trunks_page.in_use',
            { names: removingUsers.map((agent) => agent.name).join(', ') },
            removingUsers.length,
          )
        "
        class="mt-4"
      />
      <NeInlineNotification
        v-if="deleteError"
        kind="error"
        :title="t('agents.cannot_delete_trunk')"
        :description="describe(deleteError)"
        class="mt-4"
      />
    </NeModal>
  </div>
</template>
