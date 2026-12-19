<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
  useRoute,
  useRouter,
  type RouteLocationRaw,
} from 'vue-router'
import { useMutation, useQueryCache } from '@pinia/colada'
import {
  NeBadgeV2,
  NeButton,
  NeDropdown,
  NeInlineNotification,
  type NeDropdownItem,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faArrowRight,
  faChartLine,
  faCirclePlus,
  faEye,
  faPenToSquare,
  faTrash,
} from '@fortawesome/free-solid-svg-icons'
import { faAiSpark } from '@nethesis/nethesis-solid-svg-icons'
import { request } from '@/lib/agents/api'
import { agentStatus } from '@/lib/agents/agentStatus'
import type { Agent, JsonObject, Trunk } from '@/lib/agents/types'
import {
  AGENT_PROFILES_KEY,
  useAgentProfiles,
  useAgentsCatalog,
  useAgentTrunks,
} from '@/queries/agents/agents'
import { useLoadError } from '@/composables/agents/useLoadError'
import { useAgentsNotify } from '@/composables/agents/useNotify'
import { errorMessage } from '@/composables/agents/useTask'
import PageHeader from '@/components/agents/PageHeader.vue'
import CatalogTable from '@/components/agents/CatalogTable.vue'
import AppEmptyState from '@/components/agents/AppEmptyState.vue'
import CreateAgentDrawer from '@/components/agents/CreateAgentDrawer.vue'
import StatusBadge from '@/components/agents/StatusBadge.vue'
import DeleteObjectModal from '@/components/common/DeleteObjectModal.vue'
import { usePermissions } from '@/queries/permissions/me'

const AGENT_TYPES = ['basic_voice', 'cleverai', 'consultation']
const STATUSES = ['published', 'modified', 'draft', 'pending', 'ready', 'error']
const ALWAYS_SHOWN_STATUSES = ['published', 'modified', 'draft']
const WEBHOOK_READY = ['configured', 'manual', 'verified']
const INBOUND_ROUTES: RouteLocationRaw = { name: 'routes', params: { tab: 'inbound' } }
const TRUNKS_TAB: RouteLocationRaw = { name: 'agents', params: { tab: 'trunks' } }

const { readOnly = false } = defineProps<{ readOnly?: boolean }>()

const { t, te } = useI18n()
const { can } = usePermissions()
const loadError = useLoadError()
const notify = useAgentsNotify()
const route = useRoute()
const router = useRouter()
const queryCache = useQueryCache()

const {
  state: agentsState,
  asyncStatus: agentsAsyncStatus,
  refetch: refetchAgents,
} = useAgentProfiles()
const { state: trunksState } = useAgentTrunks()
const { state: catalogState } = useAgentsCatalog()

const agents = computed(() => agentsState.value.data?.items)
const trunks = computed(() => trunksState.value.data?.items)
const catalog = computed(() => catalogState.value.data)
const sipLab = computed(() => catalog.value?.sip_lab_enabled === true)
const isLoading = computed(() => agentsState.value.status === 'pending')
const isEmpty = computed(
  () => !isLoading.value && agentsState.value.status !== 'error' && !agents.value?.length,
)

const rows = computed(() =>
  (agents.value ?? []).map((agent) => ({
    ...agent,
    type: agent.agent_type || 'basic_voice',
    typeLabel: t(`agents.agent_types.${agent.agent_type || 'basic_voice'}`),
    trunk:
      trunks.value?.find((item) => item.binding_id === agent.draft.provider_binding_id)?.name || '',
    status: agentStatus(agent),
  })),
)

const filters = computed(() => {
  const present = new Set(rows.value.map((row) => row.status))

  return [
    {
      key: 'type',
      label: t('agents.kind'),
      options: AGENT_TYPES.filter(
        (id) => id !== 'cleverai' || sipLab.value || rows.value.some((row) => row.type === id),
      ).map((id) => ({ id, label: t(`agents.agent_types.${id}`) })),
    },
    {
      key: 'status',
      label: t('common.status'),
      options: STATUSES.filter((id) => ALWAYS_SHOWN_STATUSES.includes(id) || present.has(id)).map(
        (id) => ({ id, label: t(`agents.status.${id}`) }),
      ),
    },
  ]
})

const columns = computed(() => [
  { key: 'name', label: t('common.name'), sortable: true },
  { key: 'typeLabel', label: t('agents.kind'), sortable: true, headerSort: false },
  { key: 'trunk', label: t('agents.trunk') },
  { key: 'status', label: t('common.status'), nowrap: true, sortable: true, headerSort: false },
  {
    key: 'workflow_version',
    label: t('agents.published_version'),
    sortable: true,
    headerSort: false,
  },
  { key: 'actions', label: '', nowrap: true },
])

const webhookReady = (trunk: Trunk) =>
  trunk.provider === 'cleverai' ||
  WEBHOOK_READY.includes(
    trunk.webhook_status || (trunk.webhook_secret_configured ? 'manual' : 'not_configured'),
  )

const answering = (agent: Agent) =>
  agent.agent_type !== 'consultation' &&
  agent.enabled &&
  (agent.agent_type === 'cleverai' || !!agent.workflow_version)

type SetupStep = { id: string; label: string; to: RouteLocationRaw; link: string }

const setupSteps = computed<SetupStep[]>(() => {
  const items = agents.value
  const bindings = trunks.value

  if (readOnly || !items || !bindings || !catalog.value) {
    return []
  }

  if (items.some((agent) => answering(agent) && agent.in_use === true)) {
    return []
  }
  const routesKnown = items.some(
    (agent) => agent.agent_type !== 'consultation' && typeof agent.in_use === 'boolean',
  )
  const steps: SetupStep[] = []

  if (!bindings.length) {
    steps.push({
      id: 'trunk',
      label: t('agents.agents_list.setup.trunk'),
      to: TRUNKS_TAB,
      link: t('agents.tab_trunks'),
    })
  } else if (sipLab.value && !bindings.some(webhookReady)) {
    steps.push({
      id: 'webhook',
      label: t('agents.agents_list.setup.webhook'),
      to: TRUNKS_TAB,
      link: t('agents.tab_trunks'),
    })
  }

  if (!items.some(answering)) {
    const candidate =
      items.find((agent) => agent.agent_type === 'basic_voice') ||
      items.find((agent) => agent.agent_type !== 'consultation')

    steps.push({
      id: 'publish',
      label: t('agents.agents_list.setup.publish'),
      to: candidate
        ? { name: 'agent', params: { id: candidate.agent_id } }
        : { query: { ...route.query, create: 'basic_voice' } },
      link: candidate ? candidate.name : t('agents.new_agent'),
    })
  }

  if (routesKnown && can('routes')) {
    steps.push({
      id: 'route',
      label: t('agents.agents_list.setup.route'),
      to: INBOUND_ROUTES,
      link: t('agents.go_to_inbound_routes'),
    })
  }
  return steps
})

const removing = ref<Agent>()
const isShownDeleteModal = ref(false)

function menu(row: JsonObject): NeDropdownItem[] {
  const agent = row as unknown as Agent
  const items: NeDropdownItem[] = []

  if (agent.agent_type !== 'cleverai') {
    items.push({
      id: 'activity',
      label: t('agents.view_activity'),
      icon: faChartLine,
      action: () =>
        void router.push({
          name: 'agents',
          params: { tab: 'activity' },
          query: { agent_id: agent.agent_id },
        }),
    })
  }

  if (agent.kind === 'custom' && !readOnly) {
    if (items.length) {
      items.push({ id: 'divider-1' })
    }
    items.push({
      id: 'delete',
      label: t('common.delete'),
      icon: faTrash,
      danger: true,
      action: () => showDeleteModal(agent),
    })
  }
  return items
}

const {
  mutate: deleteAgent,
  isLoading: deleting,
  error: deleteError,
  reset: resetDelete,
} = useMutation({
  mutation: (agent: Agent) =>
    request('DELETE', `/profiles/${encodeURIComponent(agent.agent_id)}`, undefined, {
      expected_revision: agent.revision,
    }),
  onSuccess(_data, agent) {
    isShownDeleteModal.value = false
    notify(t('agents.agent_deleted'), t('agents.agent_deleted_help', { name: agent.name }))
  },
  onSettled() {
    queryCache.invalidateQueries({ key: [...AGENT_PROFILES_KEY] })
  },
})

function showDeleteModal(agent: Agent) {
  resetDelete()
  removing.value = agent
  isShownDeleteModal.value = true
}

function closeDeleteModal() {
  if (!deleting.value) {
    isShownDeleteModal.value = false
  }
}

const creating = computed(() => !readOnly && typeof route.query.create === 'string')
const initialType = computed(() =>
  typeof route.query.create === 'string' ? route.query.create : undefined,
)
const drawer = useTemplateRef<InstanceType<typeof CreateAgentDrawer>>('drawer')

const withoutCreate = () => {
  const query = { ...route.query }
  delete query.create
  return query
}

function openCreate() {
  void router.push({ query: { ...route.query, create: 'basic_voice' } })
}

function closeCreate() {
  void router.push({ query: withoutCreate() })
}

const guard = () => (creating.value ? (drawer.value?.confirmClose() ?? true) : true)

onBeforeRouteLeave(guard)
onBeforeRouteUpdate((to) =>
  to.path === route.path && to.query.create === route.query.create ? true : guard(),
)

const deleteErrorText = computed(() =>
  deleteError.value ? errorMessage(deleteError.value, t, te) : '',
)
</script>

<template>
  <div>
    <PageHeader :description="t('agents.agents_help')">
      <NeButton
        v-if="can('routes')"
        kind="secondary"
        size="lg"
        @click="router.push(INBOUND_ROUTES)"
      >
        <template #prefix>
          <FontAwesomeIcon :icon="faArrowRight" class="size-4" aria-hidden="true" />
        </template>
        {{ t('agents.go_to_inbound_routes') }}
      </NeButton>
      <NeButton v-if="!isEmpty && !readOnly" kind="primary" size="lg" @click="openCreate">
        <template #prefix>
          <FontAwesomeIcon :icon="faCirclePlus" class="size-4" aria-hidden="true" />
        </template>
        {{ t('agents.new_agent') }}
      </NeButton>
    </PageHeader>
    <div class="flex flex-col gap-6">
      <NeInlineNotification
        v-if="setupSteps.length"
        kind="info"
        :title="t('agents.agents_list.setup.title')"
        class="max-w-3xl"
        data-testid="setup-notice"
      >
        <template #description>
          <span class="block">{{ t('agents.agents_list.setup.description') }}</span>
          <ol class="mt-1 list-inside list-decimal">
            <li v-for="item in setupSteps" :key="item.id" :data-step="item.id">
              {{ item.label }}:
              <RouterLink :to="item.to" class="font-medium underline">{{ item.link }}</RouterLink>
            </li>
          </ol>
        </template>
      </NeInlineNotification>
      <NeInlineNotification
        v-if="agentsState.status === 'error'"
        kind="error"
        :title="loadError(agentsState.error)"
        :primary-button-label="t('common.retry')"
        @primary-click="refetchAgents()"
      />
      <CatalogTable
        :rows="rows"
        :loading="isLoading"
        :updating="!isLoading && agentsAsyncStatus === 'loading'"
        row-key="agent_id"
        view-state-id="agentsTable"
        :aria-label="t('agents.tab_agents')"
        :search-placeholder="t('agents.filter_agents')"
        :filters="filters"
        :search-keys="['name', 'typeLabel', 'trunk', 'agent_id']"
        :empty-title="t('agents.agents_list.none_found')"
        :columns="columns"
      >
        <template #empty>
          <AppEmptyState
            v-if="agentsState.status !== 'error'"
            :title="t('agents.no_agents')"
            :description="readOnly ? '' : t('agents.no_agents_help')"
            :icon="faAiSpark"
          >
            <NeButton v-if="!readOnly" kind="primary" size="lg" @click="openCreate">
              <template #prefix>
                <FontAwesomeIcon :icon="faCirclePlus" class="size-4" aria-hidden="true" />
              </template>
              {{ t('agents.new_agent') }}
            </NeButton>
          </AppEmptyState>
        </template>
        <template #name="{ row }">
          <div class="flex flex-wrap items-center gap-2">
            <RouterLink
              :to="{ name: 'agent', params: { id: String(row.agent_id) } }"
              class="text-primary-active font-medium wrap-anywhere hover:underline"
            >
              {{ row.name }}
            </RouterLink>
            <NeBadgeV2 v-if="row.kind === 'builtin'" kind="gray" size="xs" class="shrink-0">
              {{ t('agents.builtin') }}
            </NeBadgeV2>
          </div>
        </template>
        <template #trunk="{ row }">
          <span class="wrap-anywhere">{{ row.trunk || t('agents.not_selected') }}</span>
        </template>
        <template #status="{ row }">
          <StatusBadge :status="String(row.status)" />
        </template>
        <template #workflow_version="{ row }">{{ row.workflow_version || '-' }}</template>
        <template #actions="{ row }">
          <div class="-ml-2.5 flex gap-2 xl:ml-0 xl:justify-end">
            <NeButton
              kind="tertiary"
              @click="router.push({ name: 'agent', params: { id: String(row.agent_id) } })"
            >
              <template #prefix>
                <FontAwesomeIcon
                  :icon="readOnly ? faEye : faPenToSquare"
                  class="size-4"
                  aria-hidden="true"
                />
              </template>
              {{ readOnly ? t('common.details') : t('common.edit') }}
              <span class="sr-only">{{ row.name }}</span>
            </NeButton>
            <NeDropdown
              v-if="menu(row).length"
              :items="menu(row)"
              :align-to-right="true"
              :open-menu-aria-label="t('agents.open_agent_menu', { name: String(row.name) })"
            />
          </div>
        </template>
      </CatalogTable>
    </div>
    <CreateAgentDrawer
      ref="drawer"
      :is-shown="creating"
      :initial-type="initialType"
      :catalog="catalog"
      :trunks="trunks"
      :agents="agents"
      @close="closeCreate"
    />
    <DeleteObjectModal
      :visible="isShownDeleteModal"
      :title="t('agents.delete_agent')"
      :primary-label="t('common.delete')"
      :deleting="deleting"
      :error-title="deleteErrorText ? t('agents.cannot_delete_agent') : ''"
      :error-description="deleteErrorText"
      @close="closeDeleteModal"
      @primary-click="removing && deleteAgent(removing)"
    >
      <p>{{ t('agents.delete_agent_help', { name: removing?.name ?? '' }) }}</p>
    </DeleteObjectModal>
  </div>
</template>
