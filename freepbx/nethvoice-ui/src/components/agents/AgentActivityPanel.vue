<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import {
  NeBadgeV2,
  NeButton,
  NeCard,
  NeDropdownFilterV2,
  NeHeading,
  NeInlineNotification,
  NePaginator,
  NeSkeleton,
  NeTable,
  NeTableBody,
  NeTableCell,
  NeTableHead,
  NeTableHeadCell,
  NeTableRow,
  NeTextInput,
  type NeDropdownFilterV2Option,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faArrowRightArrowLeft,
  faArrowsRotate,
  faChevronLeft,
  faChevronRight,
  faCircleCheck,
  faEye,
  faMagnifyingGlass,
  faPhone,
  faPlug,
  faStopwatch,
  faTriangleExclamation,
  faVolumeHigh,
} from '@fortawesome/free-solid-svg-icons'
import PageHeader from '@/components/agents/PageHeader.vue'
import CounterCard from '@/components/agents/CounterCard.vue'
import AppEmptyState from '@/components/agents/AppEmptyState.vue'
import StatusBadge from '@/components/agents/StatusBadge.vue'
import AppExpandable from '@/components/agents/AppExpandable.vue'
import UpdatingTableContainer from '@/components/common/UpdatingTableContainer.vue'
import { errorCode, request } from '@/lib/agents/api'
import {
  duration,
  formatDateTime,
  formatDay,
  formatNumber,
  formatPercent,
  phoneNumber,
  runErrorReason,
  runPage,
} from '@/lib/agents/monitoring'
import type {
  MonitoringHealth,
  MonitoringSummary,
  Performance,
  Run,
  RunList,
} from '@/lib/agents/types'
import { useLoadError } from '@/composables/agents/useLoadError'
import { usePolling } from '@/composables/usePolling'
import { useCompactTable } from '@/composables/useCompactTable'
import {
  AGENT_MONITORING_KEY,
  AGENT_RUNS_KEY,
  useAgentProfiles,
  useAgentsCatalog,
} from '@/queries/agents/agents'
import { useLoginStore } from '@/stores/login'

const REFRESH_INTERVAL = 30_000
const SEARCH_DELAY = 300
const DEFAULT_RUNS_PAGE_SIZE = 25
const TABLE_PAGE_SIZE = 5
const DAY_MS = 86_400_000

const OUTCOMES = [
  'running',
  'completed',
  'transferred',
  'ended_by_agent',
  'fallback',
  'failed',
  'interrupted',
]

const DAY_COLUMNS = [
  'completed',
  'transferred',
  'fallback',
  'failed',
  'interrupted',
  'ended_by_agent',
]

const PHASE_ORDER = [
  'snapshot',
  'admission',
  'binding',
  'routing_context',
  'origination',
  'webhook_wait',
  'provider_accept',
  'provider_answer',
  'provider_sideband',
  'media_bridge',
  'media_prepare',
  'provider_start',
  'provider_stream',
  'greeting',
  'provider_audio',
  'response',
  'tool',
  'transfer',
  'fallback',
  'cleanup',
]

const { t, te, locale } = useI18n()

const compactCalls = useCompactTable(useTemplateRef('callsTable'))

const compactDays = useCompactTable(useTemplateRef('daysTable'))

const shownDayColumns = computed(() =>
  compactDays.value ? DAY_COLUMNS.filter((column) => column !== 'ended_by_agent') : DAY_COLUMNS,
)
const loadError = useLoadError()
const route = useRoute()
const router = useRouter()
const loginStore = useLoginStore()
const lang = computed(() => String(locale.value))

const filterLabels = computed(() => ({
  clearFilterLabel: t('ne_dropdown_filter.clear_selection'),
  openMenuAriaLabel: t('ne_dropdown_filter.open_filter'),
  noOptionsLabel: t('ne_dropdown_filter.no_options'),
  moreOptionsHiddenLabel: t('ne_dropdown_filter.more_options_hidden'),
  clearSearchLabel: t('ne_dropdown_filter.clear_search'),
}))

const paginatorLabels = computed(() => ({
  previousLabel: t('ne_table.go_to_previous_page'),
  nextLabel: t('ne_table.go_to_next_page'),
  navPaginationLabel: t('ne_table.pagination'),
  rangeOfTotalLabel: t('ne_table.of'),
  pageSizeLabel: t('ne_table.show'),
}))

const periodOptions = computed<NeDropdownFilterV2Option[]>(() => [
  { id: 'default', label: t('agents.monitoring.available_history') },
  { id: '1', label: t('agents.monitoring.last_day') },
  { id: '7', label: t('agents.monitoring.last7') },
  { id: '30', label: t('agents.monitoring.last30') },
  { id: '90', label: t('agents.monitoring.last90') },
  { id: 'custom', label: t('agents.monitoring.custom') },
])

const initialAgent = typeof route.query.agent_id === 'string' ? route.query.agent_id : ''

const periodFilter = ref<NeDropdownFilterV2Option[]>([])
const period = computed(() => periodFilter.value[0]?.id ?? 'default')
const from = ref('')
const to = ref('')
const agentFilter = ref<NeDropdownFilterV2Option[]>(
  initialAgent ? [{ id: initialAgent, label: initialAgent }] : [],
)
const providerFilter = ref<NeDropdownFilterV2Option[]>([])
const outcomeFilter = ref<NeDropdownFilterV2Option[]>([])
const page = ref(1)
const pageSize = ref(DEFAULT_RUNS_PAGE_SIZE)
const search = ref('')
const debouncedSearch = ref('')
const windowEnd = ref(new Date())

watch(search, (value, _previous, cleanup) => {
  const timer = setTimeout(() => {
    debouncedSearch.value = value.trim()
  }, SEARCH_DELAY)
  cleanup(() => clearTimeout(timer))
})

const ids = (options: NeDropdownFilterV2Option[]) => options.map((option) => option.id).join(',')

const commonFilters = computed(() => {
  const filters: Record<string, string> = {}

  if (agentFilter.value.length) {
    filters.agent_id = ids(agentFilter.value)
  }

  if (providerFilter.value.length) {
    filters.provider = ids(providerFilter.value)
  }

  if (period.value === 'custom') {
    if (from.value) {
      filters.from = new Date(`${from.value}T00:00:00`).toISOString()
    }

    if (to.value) {
      filters.to = new Date(`${to.value}T23:59:59`).toISOString()
    }
  } else if (period.value !== 'default') {
    const start = new Date(windowEnd.value.getTime() - Number(period.value) * DAY_MS)
    start.setUTCMinutes(0, 0, 0)
    filters.from = start.toISOString()
  }
  return filters
})

const validRange = computed(
  () => period.value !== 'custom' || (!!from.value && !!to.value && from.value <= to.value),
)

const pageFiltersChanged = computed(
  () => period.value !== 'default' || !!agentFilter.value.length || !!providerFilter.value.length,
)

const runFilters = computed(() => ({
  ...commonFilters.value,
  page: page.value,
  ...(pageSize.value !== DEFAULT_RUNS_PAGE_SIZE ? { page_size: pageSize.value } : {}),
  ...(debouncedSearch.value ? { query: debouncedSearch.value } : {}),
  ...(outcomeFilter.value.length ? { outcome: ids(outcomeFilter.value) } : {}),
}))

watch(
  [commonFilters, debouncedSearch, outcomeFilter, pageSize],
  () => {
    page.value = 1
  },
  { deep: true },
)

const { state: catalogState } = useAgentsCatalog()
const { state: profilesState } = useAgentProfiles()

const timeZone = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || ''
  } catch {
    return ''
  }
})()

const TIMEZONE_ERRORS = ['invalid_monitoring_timezone', 'monitoring_timezone_unavailable']

async function loadSummary(signal: AbortSignal) {
  if (timeZone) {
    try {
      const { summary: data } = await request<{ summary: MonitoringSummary }>(
        'GET',
        '/monitoring/summary',
        undefined,
        { ...commonFilters.value, timezone: timeZone },
        signal,
      )
      return { ...data, utcDays: timeZone === 'UTC' }
    } catch (error) {
      if (!TIMEZONE_ERRORS.includes(errorCode(error))) {
        throw error
      }
    }
  }
  const { summary: data } = await request<{ summary: MonitoringSummary }>(
    'GET',
    '/monitoring/summary',
    undefined,
    commonFilters.value,
    signal,
  )
  return { ...data, utcDays: true }
}

const {
  state: summaryState,
  asyncStatus: summaryAsyncStatus,
  refetch: refetchSummary,
} = useQuery({
  key: () => [...AGENT_MONITORING_KEY, 'summary', commonFilters.value],
  enabled: () => loginStore.isAuthenticated && validRange.value,
  query: ({ signal }) => loadSummary(signal),
})

const {
  state: healthState,
  asyncStatus: healthAsyncStatus,
  refetch: refetchHealth,
} = useQuery({
  key: () => [...AGENT_MONITORING_KEY, 'health'],
  enabled: () => loginStore.isAuthenticated,
  query: async ({ signal }) =>
    (
      await request<{ health: MonitoringHealth }>(
        'GET',
        '/monitoring/health',
        undefined,
        undefined,
        signal,
      )
    ).health,
})

const {
  state: runsState,
  asyncStatus: runsAsyncStatus,
  refetch: refetchRuns,
} = useQuery({
  key: () => [...AGENT_RUNS_KEY, runFilters.value],
  enabled: () => loginStore.isAuthenticated && validRange.value,
  query: async ({ signal }) =>
    runPage(
      runFilters.value.query
        ? await request<RunList>('POST', '/runs/search', runFilters.value, undefined, signal)
        : await request<RunList>('GET', '/runs', undefined, runFilters.value, signal),
    ),
})

const summary = computed(() => summaryState.value.data)
const health = computed(() => healthState.value.data)
const runs = computed(() => runsState.value.data)
const runsLoading = computed(
  () => runsState.value.status === 'pending' && runsAsyncStatus.value === 'loading',
)
const runsFetching = computed(() => runsAsyncStatus.value === 'loading')
const summaryLoading = computed(
  () => summaryState.value.status === 'pending' && summaryAsyncStatus.value === 'loading',
)
const refreshing = computed(
  () =>
    summaryAsyncStatus.value === 'loading' ||
    runsAsyncStatus.value === 'loading' ||
    healthAsyncStatus.value === 'loading',
)
const requestFailed = computed(
  () =>
    summaryState.value.status === 'error' ||
    runsState.value.status === 'error' ||
    healthState.value.status === 'error',
)
const requestError = computed(() =>
  loadError(
    summaryState.value.status === 'error' ? summaryState.value.error : undefined,
    runsState.value.status === 'error' ? runsState.value.error : undefined,
    healthState.value.status === 'error' ? healthState.value.error : undefined,
  ),
)

function refresh() {
  windowEnd.value = new Date()
  refetchSummary()
  refetchHealth()
  refetchRuns()
}

usePolling(
  () => {
    refetchSummary()
    refetchHealth()
    refetchRuns()
  },
  REFRESH_INTERVAL,
  () => loginStore.isAuthenticated && validRange.value,
)

const runsTotal = computed<number | undefined>(() => {
  if (typeof runs.value?.total === 'number') {
    return runs.value.total
  }
  const counts = summary.value

  if (!counts?.coverage || debouncedSearch.value) {
    return undefined
  }

  if (!outcomeFilter.value.length) {
    return counts.coverage.total_runs
  }
  const wanted = outcomeFilter.value.map((option) => option.id)
  return counts.outcomes
    .filter((item) => wanted.includes(item.outcome))
    .reduce((sum, item) => sum + item.count, 0)
})

const pageSizes = computed(() =>
  typeof runs.value?.page_size === 'number' ? [10, 25, 50, 100] : [DEFAULT_RUNS_PAGE_SIZE],
)

const agentOptions = computed<NeDropdownFilterV2Option[]>(() =>
  (profilesState.value.data?.items ?? [])
    .filter((agent) => agent.agent_type !== 'cleverai')
    .map((agent) => ({ id: agent.agent_id, label: agent.name })),
)

watch(agentOptions, (options) => {
  const named = agentFilter.value.map(
    (selected) => options.find((option) => option.id === selected.id) ?? selected,
  )

  if (named.some((option, index) => option.label !== agentFilter.value[index]?.label)) {
    agentFilter.value = named
  }
})

const providerOptions = computed<NeDropdownFilterV2Option[]>(() => [
  { id: 'openai', label: 'OpenAI' },
  ...(catalogState.value.data?.sip_lab_enabled ||
  providerFilter.value.some((option) => option.id === 'grok')
    ? [{ id: 'grok', label: 'Grok' }]
    : []),
])

const outcomeOptions = computed<NeDropdownFilterV2Option[]>(() =>
  OUTCOMES.map((id) => ({ id, label: t(`agents.run_outcomes.${id}`) })),
)

function resetFilters() {
  periodFilter.value = []
  from.value = ''
  to.value = ''
  agentFilter.value = []
  providerFilter.value = []
}

function resetRunFilters() {
  search.value = ''
  debouncedSearch.value = ''
  outcomeFilter.value = []
}

const outcomeCount = (value: string) =>
  Number(summary.value?.outcomes?.find((item) => item.outcome === value)?.count ?? 0)

function share(count: number) {
  const total = summary.value?.coverage.total_runs ?? 0
  return total
    ? t('agents.monitoring_page.share_of_calls', {
        percent: formatPercent(count, total, lang.value),
      })
    : ''
}

const kpis = computed(() => {
  const coverage = summary.value?.coverage

  if (!coverage) {
    return []
  }
  const completed = outcomeCount('completed')
  const transferred = outcomeCount('transferred')
  const failures = outcomeCount('fallback') + outcomeCount('failed')

  return [
    {
      id: 'total',
      label: t('agents.monitoring_page.calls'),
      value: coverage.total_runs,
      icon: faPhone,
      note: '',
    },
    {
      id: 'completed',
      label: t('agents.monitoring_page.completed'),
      value: completed,
      icon: faCircleCheck,
      note: share(completed),
    },
    {
      id: 'transferred',
      label: t('agents.monitoring_page.transferred'),
      value: transferred,
      icon: faArrowRightArrowLeft,
      note: share(transferred),
    },
    {
      id: 'failures',
      label: t('agents.monitoring_page.fallbacks_failures'),
      value: failures,
      icon: faTriangleExclamation,
      note: share(failures),
    },
  ].map((kpi) => ({ ...kpi, value: formatNumber(kpi.value, lang.value) }))
})

const performance = computed(() =>
  (
    [
      ['run_duration', faStopwatch],
      ['setup_duration', faPlug],
      ['first_output', faVolumeHigh],
    ] as const
  ).map(([metric, icon]) => {
    const value = summary.value?.latencies?.[metric]
    const samples = value?.samples ?? 0

    return {
      id: metric,
      label: t(`agents.monitoring_page.metrics.${metric}`),
      value: duration(value?.p95_ms, lang.value),
      icon,
      note: t('agents.monitoring_page.measured_calls', { count: samples }, samples),
      tooltip: metric === 'first_output' ? t('agents.monitoring_page.first_answer_help') : '',
    }
  }),
)

const days = computed(() => {
  const rows = new Map<string, Record<string, number> & { total: number }>()

  for (const item of summary.value?.trends ?? []) {
    const row = rows.get(item.day) ?? { total: 0 }
    row.total += Number(item.count)
    row[item.outcome] = (row[item.outcome] ?? 0) + Number(item.count)
    rows.set(item.day, row)
  }
  return [...rows.entries()].map(([day, row]) => ({
    day,
    label: formatDay(day, lang.value, summary.value?.resolution === 'month'),
    row,
  }))
})

const label = (key: string, fallback: string) => (te(key) ? t(key) : fallback)

const rank = (id: string) => {
  const index = PHASE_ORDER.indexOf(id)
  return index < 0 ? PHASE_ORDER.length : index
}

function aggregate(items: Performance[], tools: boolean) {
  const groups = new Map<string, Performance[]>()
  const sorted = tools ? items : [...items].sort((a, b) => rank(a.id) - rank(b.id))

  for (const item of sorted) {
    groups.set(item.id, [...(groups.get(item.id) ?? []), item])
  }
  return [...groups.entries()].map(([id, rows]) => {
    const count = (row: Performance) => (tools ? (row.invocations ?? row.samples) : row.samples)
    const reference =
      rows.find((row) => row.status === 'completed' && row.samples) ??
      rows.find((row) => row.samples) ??
      rows[0]

    return {
      id,
      name: label(
        tools
          ? `agents.tool_names.${id.replaceAll('.', '_')}`
          : `agents.monitoring.phases_map.${id}`,
        id,
      ),
      count: rows.reduce((sum, row) => sum + count(row), 0),
      failed: rows
        .filter((row) => row.status === 'failed' || row.status === 'denied')
        .reduce((sum, row) => sum + count(row), 0),
      p50: duration(reference?.p50_ms, lang.value),
      p95: duration(reference?.p95_ms, lang.value),
    }
  })
}

const tablePages = ref<Record<string, number>>({ phases: 1, tools: 1 })

const performanceTables = computed(() => [
  {
    id: 'phases',
    title: t('agents.monitoring.phases'),
    countLabel: t('agents.monitoring.samples'),
    rows: aggregate(summary.value?.phases ?? [], false),
  },
  {
    id: 'tools',
    title: t('agents.monitoring.tools'),
    countLabel: t('agents.monitoring.invocations'),
    rows: aggregate(summary.value?.tools ?? [], true),
  },
])

watch(performanceTables, (tables) => {
  for (const table of tables) {
    const last = Math.max(1, Math.ceil(table.rows.length / TABLE_PAGE_SIZE))

    if ((tablePages.value[table.id] ?? 1) > last) {
      tablePages.value[table.id] = last
    }
  }
})

function pageRows<T>(id: string, rows: T[]) {
  const current = tablePages.value[id] ?? 1
  return rows.slice((current - 1) * TABLE_PAGE_SIZE, current * TABLE_PAGE_SIZE)
}

const delivery = computed(() => {
  const value = health.value

  if (!value || value.stale) {
    return []
  }
  const warn = (count?: number) => (count ? 'fallback' : '')
  const count = (amount?: number) => (amount == null ? '—' : formatNumber(amount, lang.value))
  const coverage = summary.value?.coverage

  return [
    {
      id: 'spool',
      label: t('agents.monitoring.health_keys.spool_writable'),
      value: t(
        value.spool_writable
          ? 'agents.monitoring.spool_writable'
          : 'agents.monitoring.spool_not_writable',
      ),
      status: value.spool_writable ? 'completed' : 'failed',
    },
    {
      id: 'active',
      label: t('agents.monitoring.health_keys.active_calls'),
      value: count(value.active_calls),
      status: '',
    },
    {
      id: 'pending',
      label: t('agents.monitoring.health_keys.queue_depth'),
      value: count(value.queue_depth),
      status: warn(value.queue_depth),
    },
    {
      id: 'oldest',
      label: t('agents.monitoring.health_keys.oldest_pending_seconds'),
      value:
        value.oldest_pending_seconds == null ? '—' : `${count(value.oldest_pending_seconds)} s`,
      status: warn(value.oldest_pending_seconds),
    },
    {
      id: 'dropped',
      label: t('agents.monitoring.health_keys.dropped'),
      value: count(value.dropped),
      status: warn(value.dropped),
    },
    {
      id: 'retries',
      label: t('agents.monitoring.health_keys.retries'),
      value: count(value.retries),
      status: warn(value.retries),
    },
    {
      id: 'signatures',
      label: t('agents.invalid_signatures'),
      value: count(value.invalid_webhook_signatures),
      status: warn(value.invalid_webhook_signatures),
    },
    ...(coverage
      ? [
          {
            id: 'partial',
            label: t('agents.monitoring_page.partial_calls'),
            value: count(coverage.partial_runs),
            status: warn(coverage.partial_runs),
          },
          {
            id: 'unfinished',
            label: t('agents.monitoring_page.unfinished_calls'),
            value: count(coverage.incomplete_runs),
            status: warn(coverage.incomplete_runs),
          },
        ]
      : []),
    ...(value.historical_delivery_warning
      ? [
          {
            id: 'historical-warning',
            label: t('agents.monitoring.health_keys.historical_warning'),
            value: t('agents.monitoring.historical_warning_detail'),
            status: '',
          },
        ]
      : []),
    {
      id: 'last',
      label: t('agents.monitoring.health_keys.last_write_at'),
      value: value.last_write_at ? formatDateTime(value.last_write_at, lang.value) : '—',
      status: '',
    },
  ]
})

const healthWarning = computed(
  () => health.value?.stale || health.value?.degraded || health.value?.ari_connected === false,
)

const diagnosticsOpen = ref(false)

function showDiagnostics() {
  if (diagnosticsOpen.value) {
    document.getElementById('diagnostics')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    return
  }
  diagnosticsOpen.value = true
}

function reason(run: Run) {
  if (!run.error_code) {
    return ''
  }
  return runErrorReason(run.error_code, t, te) ?? t('agents.monitoring.run_errors.other')
}

const runsEmpty = computed(() => runsState.value.status === 'success' && !runs.value?.items?.length)
const runFiltersChanged = computed(() => !!search.value || !!outcomeFilter.value.length)
const runsFiltered = computed(() => pageFiltersChanged.value || runFiltersChanged.value)
function resetEmptyFilters() {
  if (runFiltersChanged.value) resetRunFilters()
  else resetFilters()
}
</script>

<template>
  <div>
    <PageHeader :description="t('agents.monitoring_page.description')">
      <NeButton kind="secondary" size="lg" :loading="refreshing" @click="refresh">
        <template #prefix>
          <FontAwesomeIcon :icon="faArrowsRotate" class="size-4" aria-hidden="true" />
        </template>
        {{ t('agents.refresh') }}
      </NeButton>
    </PageHeader>
    <div class="mb-6 flex flex-wrap items-center gap-4">
      <NeDropdownFilterV2
        v-model="periodFilter"
        kind="radio"
        :label="t('agents.monitoring.period')"
        :options="periodOptions"
        :show-clear-filter="false"
        v-bind="filterLabels"
      />
      <NeDropdownFilterV2
        v-model="agentFilter"
        kind="checkbox"
        :label="t('agents.monitoring_page.agent')"
        :options="agentOptions"
        v-bind="filterLabels"
      />
      <NeDropdownFilterV2
        v-model="providerFilter"
        kind="checkbox"
        :label="t('agents.provider')"
        :options="providerOptions"
        v-bind="filterLabels"
      />
      <NeButton kind="tertiary" :disabled="!pageFiltersChanged" @click="resetFilters">
        {{ t('common.reset_filters') }}
      </NeButton>
    </div>
    <div v-if="period === 'custom'" class="mb-6 grid max-w-xl grid-cols-1 gap-4 sm:grid-cols-2">
      <NeTextInput v-model="from" type="date" :label="t('agents.monitoring.from')" />
      <NeTextInput v-model="to" type="date" :label="t('agents.monitoring.to')" />
    </div>
    <div class="flex flex-col gap-12">
      <div
        v-if="!validRange || requestFailed || healthWarning"
        class="flex max-w-3xl flex-col gap-4"
      >
        <NeInlineNotification
          v-if="!validRange"
          kind="warning"
          :title="t('agents.monitoring.invalid_range')"
        />
        <NeInlineNotification
          v-if="requestFailed"
          data-testid="monitoring-request-error"
          kind="error"
          :title="requestError"
        />
        <NeInlineNotification
          v-if="healthWarning"
          data-testid="monitoring-health-warning"
          kind="warning"
          :title="t('agents.monitoring_page.attention_title')"
          :description="
            health?.stale
              ? t('agents.monitoring_page.stale_description')
              : t('agents.monitoring_page.attention_description')
          "
          :primary-button-label="t('agents.monitoring_page.show_diagnostics')"
          @primary-click="showDiagnostics"
        />
      </div>
      <NeSkeleton v-if="summaryLoading" :lines="4" />
      <section
        v-if="kpis.length"
        :aria-label="t('agents.monitoring_page.overview')"
        class="grid grid-cols-1 gap-6 sm:grid-cols-2 xl:grid-cols-4"
      >
        <CounterCard
          v-for="kpi in kpis"
          :key="kpi.id"
          :title="kpi.label"
          :value="kpi.value"
          :icon="kpi.icon"
          :note="kpi.note"
          :testid="`monitoring-${kpi.id}`"
        />
      </section>
      <section>
        <NeHeading tag="h5" class="mb-3">{{ t('agents.monitoring_page.calls') }}</NeHeading>
        <div class="mb-6 flex flex-wrap items-center gap-4">
          <NeTextInput
            v-model="search"
            data-testid="run-search"
            is-search
            :placeholder="t('agents.monitoring_page.search_placeholder')"
            :aria-label="t('agents.monitoring_page.search')"
            :clear-search-label="t('ne_text_input.clear_search')"
            class="w-full sm:w-80"
          />
          <NeDropdownFilterV2
            v-model="outcomeFilter"
            kind="checkbox"
            :label="t('agents.monitoring_page.outcome')"
            :options="outcomeOptions"
            v-bind="filterLabels"
          />
          <NeButton kind="tertiary" :disabled="!runFiltersChanged" @click="resetRunFilters">
            {{ t('common.reset_filters') }}
          </NeButton>
        </div>
        <AppEmptyState
          v-if="runsEmpty && !runsFiltered"
          :icon="faPhone"
          :title="t('agents.monitoring_page.no_calls_yet')"
          :description="t('agents.monitoring_page.no_calls_yet_help')"
        />
        <AppEmptyState
          v-else-if="runsEmpty"
          :icon="faMagnifyingGlass"
          :title="t('agents.monitoring_page.no_calls')"
          :description="t('common.try_changing_search_filters')"
        >
          <NeButton kind="tertiary" @click="resetEmptyFilters">
            {{ t('common.reset_filters') }}
          </NeButton>
        </AppEmptyState>
        <UpdatingTableContainer v-else :updating="!runsLoading && runsFetching">
          <NeTable
            ref="callsTable"
            data-testid="calls-table"
            :aria-label="t('agents.monitoring_page.calls')"
            :loading="runsLoading"
            :skeleton-columns="7"
            :skeleton-rows="5"
            card-breakpoint="xl"
          >
            <NeTableHead>
              <NeTableHeadCell class="whitespace-nowrap">
                {{ t('agents.monitoring_page.started') }}
              </NeTableHeadCell>
              <NeTableHeadCell class="whitespace-nowrap">
                {{ t('agents.monitoring_page.caller') }}
              </NeTableHeadCell>
              <NeTableHeadCell v-if="!compactCalls">
                {{ t('agents.monitoring_page.called_number') }}
              </NeTableHeadCell>
              <NeTableHeadCell class="whitespace-nowrap">
                {{ t('agents.monitoring_page.agent') }}
              </NeTableHeadCell>
              <NeTableHeadCell class="whitespace-nowrap">
                {{ t('agents.monitoring_page.outcome') }}
              </NeTableHeadCell>
              <NeTableHeadCell class="whitespace-nowrap">
                {{ t('agents.monitoring_page.duration') }}
              </NeTableHeadCell>
              <NeTableHeadCell>
                <span class="sr-only">{{ t('common.actions') }}</span>
              </NeTableHeadCell>
            </NeTableHead>
            <NeTableBody>
              <NeTableRow v-for="run in runs?.items ?? []" :key="run.run_id">
                <NeTableCell :data-label="t('agents.monitoring_page.started')">
                  <span>{{ formatDateTime(run.started_at, lang) }}</span>
                </NeTableCell>
                <NeTableCell :data-label="t('agents.monitoring_page.caller')">
                  <span class="whitespace-nowrap" data-testid="run-caller">
                    {{ phoneNumber(run.caller_number) }}
                  </span>
                </NeTableCell>
                <NeTableCell
                  v-if="!compactCalls"
                  :data-label="t('agents.monitoring_page.called_number')"
                >
                  <span class="whitespace-nowrap" data-testid="run-called">
                    {{ phoneNumber(run.called_number) }}
                  </span>
                </NeTableCell>
                <NeTableCell :data-label="t('agents.monitoring_page.agent')">
                  <span class="text-primary-neutral break-words">
                    {{ run.agent_name || run.agent_id }}
                  </span>
                </NeTableCell>
                <NeTableCell :data-label="t('agents.monitoring_page.outcome')">
                  <div class="flex flex-col items-start gap-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <StatusBadge :status="run.outcome" class="whitespace-normal!" />
                      <NeBadgeV2 v-if="run.incomplete" kind="amber" size="xs">
                        {{ t('agents.monitoring.incomplete') }}
                      </NeBadgeV2>
                    </div>
                    <span v-if="run.error_code" class="text-tertiary-neutral">
                      {{ reason(run) }}
                    </span>
                  </div>
                </NeTableCell>
                <NeTableCell :data-label="t('agents.monitoring_page.duration')">
                  <span class="whitespace-nowrap">{{ duration(run.duration_ms, lang) }}</span>
                </NeTableCell>
                <NeTableCell :data-label="t('common.actions')">
                  <div class="-ml-2.5 flex gap-2 xl:ml-0 xl:justify-end">
                    <NeButton
                      kind="tertiary"
                      @click="router.push({ name: 'agent-run', params: { id: run.run_id } })"
                    >
                      <template #prefix>
                        <FontAwesomeIcon :icon="faEye" class="size-4" aria-hidden="true" />
                      </template>
                      {{ t('common.details') }}
                      <span class="sr-only">{{ formatDateTime(run.started_at, lang) }}</span>
                    </NeButton>
                  </div>
                </NeTableCell>
              </NeTableRow>
            </NeTableBody>
            <template v-if="runsTotal !== undefined && runsTotal > 0" #paginator>
              <div class="relative max-w-full overflow-x-auto" data-testid="calls-pagination">
                <NePaginator
                  :current-page="page"
                  :page-size="pageSize"
                  :total-rows="runsTotal"
                  :page-sizes="pageSizes"
                  v-bind="paginatorLabels"
                  @select-page="page = $event"
                  @select-page-size="pageSize = $event"
                />
              </div>
            </template>
            <template v-else-if="page > 1 || runs?.has_more" #paginator>
              <nav
                :aria-label="t('ne_table.pagination')"
                data-testid="calls-pagination"
                class="bg-elevation-0 text-secondary-neutral flex flex-wrap items-center justify-between gap-4 border-t border-gray-200 px-6 py-3 text-sm dark:border-gray-700"
              >
                <span>
                  {{
                    t('agents.monitoring.range', {
                      from: formatNumber((page - 1) * pageSize + 1, lang),
                      to: formatNumber((page - 1) * pageSize + (runs?.items?.length ?? 0), lang),
                    })
                  }}
                </span>
                <div class="flex gap-3">
                  <NeButton
                    kind="secondary"
                    size="sm"
                    :disabled="page === 1 || runsFetching"
                    @click="page--"
                  >
                    <template #prefix>
                      <FontAwesomeIcon :icon="faChevronLeft" class="size-3" aria-hidden="true" />
                    </template>
                    {{ t('agents.monitoring.previous') }}
                  </NeButton>
                  <NeButton
                    kind="secondary"
                    size="sm"
                    :disabled="!runs?.has_more || runsFetching"
                    @click="page++"
                  >
                    {{ t('agents.monitoring.next') }}
                    <template #suffix>
                      <FontAwesomeIcon :icon="faChevronRight" class="size-3" aria-hidden="true" />
                    </template>
                  </NeButton>
                </div>
              </nav>
            </template>
          </NeTable>
        </UpdatingTableContainer>
      </section>
      <section v-if="summary?.coverage" data-testid="daily-outcomes">
        <NeHeading tag="h5" :class="summary.utcDays ? '' : 'mb-3'">
          {{ t('agents.monitoring_page.daily') }}
        </NeHeading>
        <p v-if="summary.utcDays" class="text-tertiary-neutral mt-1 mb-3 max-w-2xl">
          {{ t('agents.monitoring_page.daily_utc') }}
        </p>
        <AppEmptyState v-if="!days.length" :title="t('agents.no_results')" />
        <NeTable
          v-else
          ref="daysTable"
          :aria-label="t('agents.monitoring_page.daily')"
          card-breakpoint="xl"
        >
          <NeTableHead>
            <NeTableHeadCell class="whitespace-nowrap">
              {{ t('agents.monitoring_page.date') }}
            </NeTableHeadCell>
            <NeTableHeadCell class="whitespace-nowrap">
              {{ t('agents.monitoring_page.calls') }}
            </NeTableHeadCell>
            <NeTableHeadCell v-for="column in shownDayColumns" :key="column">
              {{ t(`agents.monitoring.columns.${column}`) }}
            </NeTableHeadCell>
          </NeTableHead>
          <NeTableBody>
            <NeTableRow v-for="day in days" :key="day.day">
              <NeTableCell :data-label="t('agents.monitoring_page.date')">
                <span class="text-primary-neutral whitespace-nowrap">{{ day.label }}</span>
              </NeTableCell>
              <NeTableCell :data-label="t('agents.monitoring_page.calls')">
                {{ formatNumber(day.row.total, lang) }}
              </NeTableCell>
              <NeTableCell
                v-for="column in shownDayColumns"
                :key="column"
                :data-label="t(`agents.monitoring.columns.${column}`)"
              >
                {{ formatNumber(day.row[column] ?? 0, lang) }}
              </NeTableCell>
            </NeTableRow>
          </NeTableBody>
        </NeTable>
      </section>
      <section id="diagnostics" class="scroll-mt-20" data-testid="diagnostics">
        <AppExpandable
          v-model="diagnosticsOpen"
          reveal
          :label="t('agents.monitoring_page.diagnostics')"
        >
          <div class="mt-6 flex flex-col gap-12">
            <NeCard
              :title="t('agents.monitoring.delivery')"
              :description="t('agents.monitoring_page.delivery_description')"
            >
              <p v-if="!delivery.length" class="text-tertiary-neutral">
                {{ t('agents.monitoring_page.health_unavailable') }}
              </p>
              <dl v-else class="grid grid-cols-1 gap-x-8 gap-y-5 sm:grid-cols-2 xl:grid-cols-4">
                <div v-for="item in delivery" :key="item.id" class="flex flex-col gap-1">
                  <dt class="text-tertiary-neutral text-sm">{{ item.label }}</dt>
                  <dd class="text-primary-neutral flex items-center gap-2">
                    <StatusBadge v-if="item.status" :status="item.status" :label="item.value" />
                    <template v-else>{{ item.value }}</template>
                  </dd>
                </div>
              </dl>
            </NeCard>
            <template v-if="summary?.coverage">
              <section>
                <NeHeading tag="h5">{{ t('agents.monitoring.performance') }}</NeHeading>
                <p class="text-tertiary-neutral mt-1 mb-3 max-w-2xl">
                  {{ t('agents.monitoring.percentiles') }}
                </p>
                <div class="grid grid-cols-1 gap-6 md:grid-cols-3">
                  <CounterCard
                    v-for="metric in performance"
                    :key="metric.id"
                    :title="metric.label"
                    :value="metric.value"
                    :icon="metric.icon"
                    :note="metric.note"
                    :tooltip="metric.tooltip"
                  />
                </div>
              </section>
              <div class="grid grid-cols-1 gap-6 2xl:grid-cols-2">
                <section v-for="table in performanceTables" :key="table.id" class="min-w-0">
                  <NeHeading tag="h5" class="mb-3">{{ table.title }}</NeHeading>
                  <AppEmptyState v-if="!table.rows.length" :title="t('agents.no_results')" />
                  <NeTable v-else :aria-label="table.title" card-breakpoint="xl">
                    <NeTableHead>
                      <NeTableHeadCell class="whitespace-nowrap">
                        {{ t('common.name') }}
                      </NeTableHeadCell>
                      <NeTableHeadCell class="whitespace-nowrap">
                        {{ table.countLabel }}
                      </NeTableHeadCell>
                      <NeTableHeadCell class="whitespace-nowrap">
                        {{ t('agents.monitoring.columns.failed') }}
                      </NeTableHeadCell>
                      <NeTableHeadCell>p50</NeTableHeadCell>
                      <NeTableHeadCell>p95</NeTableHeadCell>
                    </NeTableHead>
                    <NeTableBody>
                      <NeTableRow v-for="row in pageRows(table.id, table.rows)" :key="row.id">
                        <NeTableCell :data-label="t('common.name')">
                          <span class="text-primary-neutral">{{ row.name }}</span>
                        </NeTableCell>
                        <NeTableCell :data-label="table.countLabel">
                          {{ formatNumber(row.count, lang) }}
                        </NeTableCell>
                        <NeTableCell :data-label="t('agents.monitoring.columns.failed')">
                          <StatusBadge
                            v-if="row.failed"
                            status="failed"
                            :label="formatNumber(row.failed, lang)"
                          />
                          <template v-else>0</template>
                        </NeTableCell>
                        <NeTableCell data-label="p50">{{ row.p50 }}</NeTableCell>
                        <NeTableCell data-label="p95">{{ row.p95 }}</NeTableCell>
                      </NeTableRow>
                    </NeTableBody>
                    <template #paginator>
                      <div class="relative max-w-full overflow-x-auto">
                        <NePaginator
                          :current-page="tablePages[table.id] ?? 1"
                          :total-rows="table.rows.length"
                          :page-size="TABLE_PAGE_SIZE"
                          :page-sizes="[TABLE_PAGE_SIZE]"
                          v-bind="paginatorLabels"
                          @select-page="tablePages[table.id] = $event"
                        />
                      </div>
                    </template>
                  </NeTable>
                </section>
              </div>
            </template>
          </div>
        </AppExpandable>
      </section>
    </div>
  </div>
</template>
