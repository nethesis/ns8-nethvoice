<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useInfiniteQuery, useQuery } from '@pinia/colada'
import {
  NeBadgeV2,
  NeButton,
  NeCard,
  NeHeading,
  NeInlineNotification,
  NeSkeleton,
  NeTable,
  NeTableBody,
  NeTableCell,
  NeTableHead,
  NeTableHeadCell,
  NeTableRow,
  NeTextArea,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faArrowUpRightFromSquare,
  faArrowsRotate,
  faChevronDown,
  faChevronUp,
  faPlug,
  faStopwatch,
  faVolumeHigh,
} from '@fortawesome/free-solid-svg-icons'
import PageHeader from '@/components/agents/PageHeader.vue'
import CounterCard from '@/components/agents/CounterCard.vue'
import StatusBadge from '@/components/agents/StatusBadge.vue'
import AppExpandable from '@/components/agents/AppExpandable.vue'
import { request } from '@/lib/agents/api'
import {
  duration,
  formatDateTime,
  formatNumber,
  formatTime,
  phoneNumber,
  providerCodeText,
  runErrorReason,
  runErrorText,
  timeline,
} from '@/lib/agents/monitoring'
import type { Run, TraceEvent } from '@/lib/agents/types'
import { useLoadError } from '@/composables/agents/useLoadError'
import { usePolling } from '@/composables/usePolling'
import { AGENT_RUNS_KEY } from '@/queries/agents/agents'
import { useLoginStore } from '@/stores/login'

type TracePage = { items: TraceEvent[]; next_cursor: string | null }
type Phase = { event: TraceEvent; children: TraceEvent[] }

const RUNNING_REFRESH_INTERVAL = 5_000

const PROVIDERS: Record<string, string> = { openai: 'OpenAI', grok: 'Grok' }

const { t, te, locale } = useI18n()
const loadError = useLoadError()
const route = useRoute()
const router = useRouter()
const loginStore = useLoginStore()
const lang = computed(() => String(locale.value))
const runId = computed(() => String(route.params.id ?? ''))

const {
  state: runState,
  asyncStatus: runAsyncStatus,
  refetch: refetchRun,
} = useQuery({
  key: () => [...AGENT_RUNS_KEY, 'detail', runId.value],
  enabled: () => loginStore.isAuthenticated && !!runId.value,
  query: async ({ signal }) =>
    (
      await request<{ run: Run }>(
        'GET',
        `/runs/${encodeURIComponent(runId.value)}`,
        undefined,
        undefined,
        signal,
      )
    ).run,
})

const run = computed(() => runState.value.data)

const {
  state: traceState,
  asyncStatus: traceAsyncStatus,
  refetch: refetchTrace,
  hasNextPage,
  loadNextPage,
} = useInfiniteQuery({
  key: () => [...AGENT_RUNS_KEY, 'trace', runId.value],
  enabled: () => loginStore.isAuthenticated && !!run.value,
  initialPageParam: null as string | null,
  query: async ({ pageParam, signal }) =>
    (
      await request<{ trace: TracePage }>(
        'GET',
        `/runs/${encodeURIComponent(runId.value)}/trace`,
        undefined,
        pageParam ? { cursor: pageParam } : {},
        signal,
      )
    ).trace,
  getNextPageParam: (last) => last.next_cursor || null,
})

const loadingMore = ref(false)

async function loadMore() {
  loadingMore.value = true

  try {
    await loadNextPage()
  } finally {
    loadingMore.value = false
  }
}

const running = computed(() => run.value?.outcome === 'running')

usePolling(
  () => {
    refetchRun()
    refetchTrace()
  },
  RUNNING_REFRESH_INTERVAL,
  () => running.value,
)

const runLoading = computed(
  () => runState.value.status === 'pending' && runAsyncStatus.value === 'loading',
)
const traceLoading = computed(
  () => traceState.value.status === 'pending' && traceAsyncStatus.value === 'loading',
)
const refreshing = computed(
  () => runAsyncStatus.value === 'loading' || traceAsyncStatus.value === 'loading',
)

const events = computed(() => traceState.value.data?.pages.flatMap((page) => page.items) ?? [])

const phases = computed<Phase[]>(() => {
  const spans = new Map<string, Phase>()
  const roots: Phase[] = []

  for (const event of timeline(events.value)) {
    const parent = event.parent_span_id ? spans.get(event.parent_span_id) : undefined

    if (parent) {
      parent.children.push(event)
      continue
    }
    const phase: Phase = { event, children: [] }

    if (event.span_id) {
      spans.set(event.span_id, phase)
    }
    roots.push(phase)
  }
  return roots
})

const expanded = ref<string[]>([])

watch(runId, () => {
  expanded.value = []
})

function toggle(id: string) {
  expanded.value = expanded.value.includes(id)
    ? expanded.value.filter((value) => value !== id)
    : [...expanded.value, id]
}

function name(event: TraceEvent) {
  const keys = [
    ...(event.phase ? [`agents.monitoring.phases_map.${event.phase}`] : []),
    `agents.run_detail.events.${event.event_type}`,
    `agents.run_events.${event.event_type}`,
  ]
  const key = keys.find((item) => te(item))

  if (key) {
    return t(key)
  }
  const text = (event.phase || event.event_type).replaceAll('_', ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function start(event: TraceEvent) {
  return event.elapsed_ms != null
    ? `+${duration(event.elapsed_ms, lang.value)}`
    : formatTime(event.occurred_at, lang.value)
}

function toolName(id: string) {
  const key = `agents.tool_names.${id.replaceAll('.', '_')}`
  return te(key) ? t(key) : id
}

function details(event: TraceEvent) {
  const lines: string[] = []

  if (event.tool_id) {
    lines.push(toolName(event.tool_id) + (event.destination_id ? ` · ${event.destination_id}` : ''))
  }

  if (event.result_count != null) {
    lines.push(t('agents.directory_matches', { count: event.result_count }))
  }
  const error = [
    event.http_status ? `HTTP ${event.http_status}` : '',
    event.error_code ? runErrorText(event.error_code, t, te) : '',
    event.provider_code ? providerCodeText(event.provider_code, t, te) : '',
  ]
    .filter(Boolean)
    .join(' · ')

  if (error) {
    lines.push(error)
  }
  return lines
}

const adapters = computed<Record<string, string>>(() => ({
  realtime: 'Realtime',
  live: t('agents.monitoring.live_sip'),
  live_ws: t('agents.monitoring.live_web_socket'),
}))

const notice = computed(() => {
  const value = run.value

  if (!value?.error_code) {
    return null
  }
  const reason = runErrorReason(value.error_code, t, te) ?? t('agents.run_detail.unknown_reason')
  const sentence = t('agents.run_detail.reason_sentence', { reason })

  if (value.outcome === 'fallback') {
    return {
      kind: 'warning' as const,
      title: t('agents.run_detail.fallback_title'),
      description: t('agents.run_detail.fallback_description', { reason }),
    }
  }

  if (value.outcome === 'failed') {
    return {
      kind: 'error' as const,
      title: t('agents.run_detail.failed_title'),
      description: sentence,
    }
  }

  if (value.outcome === 'interrupted') {
    return {
      kind: 'warning' as const,
      title: t('agents.run_detail.interrupted_title'),
      description: sentence,
    }
  }
  return {
    kind: 'info' as const,
    title: t('agents.run_detail.ended_title'),
    description: sentence,
  }
})

const providerWarnings = computed(() => [
  ...new Set(
    events.value
      .filter((event) => event.event_type === 'provider_warning')
      .map((event) => String(event.provider_code ?? '')),
  ),
])

function warningText(code: string) {
  if (te(`agents.run_detail.provider_codes.${code}`)) {
    return t(`agents.run_detail.provider_codes.${code}`)
  }
  return te(`agents.monitoring.provider_codes.${code}`)
    ? t(`agents.monitoring.provider_codes.${code}`)
    : code
}

const summary = computed(() => {
  const value = run.value

  if (!value) {
    return []
  }
  return [
    { id: 'agent', label: t('agents.run_detail.agent'), value: '' },
    {
      id: 'caller',
      label: t('agents.run_detail.caller'),
      value: phoneNumber(value.caller_number),
    },
    {
      id: 'called',
      label: t('agents.run_detail.called_number'),
      value: phoneNumber(value.called_number),
    },
    { id: 'outcome', label: t('agents.run_detail.outcome'), value: '' },
    {
      id: 'started',
      label: t('agents.run_detail.started'),
      value: formatDateTime(value.started_at, lang.value),
    },
    {
      id: 'ended',
      label: t('agents.run_detail.ended'),
      value: value.ended_at ? formatDateTime(value.ended_at, lang.value) : '—',
    },
    {
      id: 'duration',
      label: t('agents.run_detail.duration'),
      value: duration(value.duration_ms, lang.value),
    },
    {
      id: 'provider',
      label: t('agents.run_detail.voice_provider'),
      value: PROVIDERS[value.provider ?? ''] ?? value.provider ?? '—',
    },
    { id: 'model', label: t('agents.run_detail.voice_model'), value: value.model || '—' },
    {
      id: 'version',
      label: t('agents.run_detail.published_version'),
      value: String(value.workflow_version),
    },
    {
      id: 'publisher',
      label: t('agents.run_detail.published_by'),
      value: value.published_by || '—',
    },
    { id: 'run', label: t('agents.run_detail.run_id'), value: value.run_id },
  ]
})

const performance = computed(() =>
  (
    [
      ['duration_ms', 'run_duration', faStopwatch],
      ['setup_duration_ms', 'setup_duration', faPlug],
      ['first_output_ms', 'first_output', faVolumeHigh],
    ] as const
  ).map(([field, metric, icon]) => ({
    id: field,
    label: t(`agents.monitoring_page.metrics.${metric}`),
    value: duration(run.value?.[field], lang.value),
    icon,
    tooltip: metric === 'first_output' ? t('agents.monitoring_page.first_answer_help') : '',
  })),
)

const transcript = computed(() => {
  const turns: { role: string; time: string; text: string[] }[] = []

  for (const item of run.value?.transcripts ?? []) {
    const last = turns[turns.length - 1]
    const text = item.text + (item.interrupted || item.truncated ? ' […]' : '')

    if (last && last.role === item.role) {
      last.text.push(text)
    } else {
      turns.push({ role: item.role, time: formatTime(item.occurred_at, lang.value), text: [text] })
    }
  }
  return turns
    .map(
      (turn) =>
        `${t(`agents.transcript_role.${turn.role}`)} (${turn.time}):\n${turn.text.join(' ')}`,
    )
    .join('\n\n')
})

const usage = computed(() => Object.entries(run.value?.usage ?? {}))

const description = computed(() =>
  run.value
    ? (run.value.caller_number ? `${run.value.caller_number} · ` : '') +
      formatDateTime(run.value.started_at, lang.value)
    : '',
)

const diagnosticsOpen = ref(false)

const partial = computed(() => run.value?.trace_status === 'partial' || run.value?.incomplete)

function refresh() {
  refetchRun()
  refetchTrace()
}

function goBack() {
  router.push({ name: 'agents', params: { tab: 'activity' } })
}
</script>

<template>
  <div>
    <PageHeader
      :title="t('agents.run_detail.title')"
      :description="description"
      :back-label="t('agents.tab_activity')"
      @back="goBack"
    >
      <template v-if="run" #badges>
        <StatusBadge :status="run.outcome" />
        <NeBadgeV2 v-if="partial" kind="amber">{{ t('agents.monitoring.incomplete') }}</NeBadgeV2>
      </template>
      <NeButton kind="secondary" size="lg" :loading="refreshing" @click="refresh">
        <template #prefix>
          <FontAwesomeIcon :icon="faArrowsRotate" class="size-4" aria-hidden="true" />
        </template>
        {{ t('agents.refresh') }}
      </NeButton>
    </PageHeader>
    <NeSkeleton v-if="runLoading" :lines="8" />
    <NeInlineNotification
      v-if="runState.status === 'error'"
      kind="error"
      :title="loadError(runState.error)"
    />
    <div v-if="run" class="flex flex-col gap-12">
      <div
        v-if="notice || providerWarnings.length || run.parent_run_id"
        class="flex max-w-3xl flex-col gap-4"
      >
        <NeInlineNotification
          v-if="notice"
          data-testid="run-outcome-notice"
          :kind="notice.kind"
          :title="notice.title"
          :description="notice.description"
          :show-details-label="t('agents.run_detail.show_details')"
        >
          <template #details>
            <span class="font-mono text-xs">
              {{ t('agents.run_detail.error_code', { code: run.error_code }) }}
            </span>
          </template>
        </NeInlineNotification>
        <NeInlineNotification
          v-for="code in providerWarnings"
          :key="code"
          data-testid="run-provider-warning"
          kind="info"
          :title="
            t(
              code === 'media_output_degraded'
                ? 'agents.run_detail.playback_warning_title'
                : 'agents.run_detail.provider_warning_title',
            )
          "
          :description="warningText(code)"
        />
        <RouterLink
          v-if="run.parent_run_id"
          :to="{ name: 'agent-run', params: { id: run.parent_run_id } }"
          class="text-primary-active focus-visible:outline-primary-focus self-start rounded-sm font-medium hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          {{ t('agents.caller_run') }}
        </RouterLink>
      </div>
      <NeCard data-testid="run-summary">
        <dl class="grid grid-cols-1 gap-x-8 gap-y-5 sm:grid-cols-2 xl:grid-cols-4">
          <div v-for="item in summary" :key="item.id" class="flex flex-col gap-1">
            <dt class="text-tertiary-neutral text-sm">{{ item.label }}</dt>
            <dd class="text-primary-neutral wrap-anywhere">
              <RouterLink
                v-if="item.id === 'agent'"
                :to="{ name: 'agent', params: { id: run.agent_id } }"
                class="text-primary-active focus-visible:outline-primary-focus rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
              >
                {{ run.agent_name || run.agent_id }}
              </RouterLink>
              <StatusBadge v-else-if="item.id === 'outcome'" :status="run.outcome" />
              <template v-else>{{ item.value }}</template>
            </dd>
          </div>
        </dl>
        <a
          v-if="run.call_record_url"
          class="text-primary-active focus-visible:outline-primary-focus mt-6 inline-flex items-center gap-2 rounded-sm font-medium hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
          :href="run.call_record_url"
          target="_blank"
          rel="noopener"
        >
          <FontAwesomeIcon :icon="faArrowUpRightFromSquare" class="size-4" aria-hidden="true" />
          {{ t('agents.run_detail.call_record') }}
          <span class="sr-only">{{ t('common.opens_in_new_tab') }}</span>
        </a>
      </NeCard>
      <section v-if="transcript" data-testid="run-transcription">
        <NeHeading tag="h5">{{ t('agents.run_detail.transcription') }}</NeHeading>
        <p class="text-tertiary-neutral mt-1 mb-3 max-w-2xl">
          {{ t('agents.run_detail.transcription_help') }}
        </p>
        <NeTextArea
          :model-value="transcript"
          readonly
          :rows="12"
          :aria-label="t('agents.run_detail.transcription')"
        />
      </section>
      <section data-testid="run-diagnostics">
        <AppExpandable
          v-model="diagnosticsOpen"
          reveal
          :label="t('agents.monitoring_page.diagnostics')"
        >
          <div class="mt-6 flex flex-col gap-12">
            <section>
              <NeHeading tag="h5" class="mb-3">{{ t('agents.monitoring.performance') }}</NeHeading>
              <div class="grid grid-cols-1 gap-6 md:grid-cols-3">
                <CounterCard
                  v-for="metric in performance"
                  :key="metric.id"
                  :title="metric.label"
                  :value="metric.value"
                  :icon="metric.icon"
                  :tooltip="metric.tooltip"
                />
              </div>
              <p v-if="run.adapter" class="text-tertiary-neutral mt-3">
                {{ t('agents.run_detail.adapter') }}: {{ adapters[run.adapter] || run.adapter }}
              </p>
            </section>
            <section>
              <NeHeading tag="h5">{{ t('agents.monitoring.timeline') }}</NeHeading>
              <p class="text-tertiary-neutral mt-1 mb-3 max-w-2xl">
                {{ t('agents.monitoring.timeline_help') }}
              </p>
              <NeInlineNotification
                v-if="partial"
                data-testid="trace-partial"
                class="mb-3 max-w-3xl"
                kind="warning"
                :title="t('agents.monitoring.partial_trace')"
                :description="t('agents.monitoring.partial_help')"
              />
              <NeInlineNotification
                v-if="traceState.status === 'error'"
                class="mb-3 max-w-3xl"
                kind="error"
                :title="loadError(traceState.error)"
              />
              <div data-testid="trace-timeline">
                <NeTable
                  :aria-label="t('agents.monitoring.timeline')"
                  :loading="traceLoading"
                  :skeleton-columns="5"
                  :skeleton-rows="6"
                  card-breakpoint="xl"
                >
                  <NeTableHead>
                    <NeTableHeadCell class="w-px pr-0!">
                      <span class="sr-only">{{ t('agents.expand') }}</span>
                    </NeTableHeadCell>
                    <NeTableHeadCell>{{ t('agents.monitoring.phase') }}</NeTableHeadCell>
                    <NeTableHeadCell>{{ t('agents.monitoring.start') }}</NeTableHeadCell>
                    <NeTableHeadCell>{{ t('agents.monitoring.duration') }}</NeTableHeadCell>
                    <NeTableHeadCell>{{ t('common.status') }}</NeTableHeadCell>
                  </NeTableHead>
                  <NeTableBody>
                    <template v-for="phase in phases" :key="phase.event.event_id">
                      <NeTableRow>
                        <NeTableCell
                          data-label=""
                          :class="['w-px pr-0!', !phase.children.length && 'max-xl:hidden']"
                        >
                          <button
                            v-if="phase.children.length"
                            type="button"
                            class="text-tertiary-neutral hover:text-primary-neutral focus-visible:outline-primary-focus flex size-6 items-center justify-center rounded-sm focus-visible:outline-2"
                            :aria-expanded="expanded.includes(phase.event.event_id)"
                            :aria-label="
                              expanded.includes(phase.event.event_id)
                                ? t('agents.collapse_item', { name: name(phase.event) })
                                : t('agents.expand_item', { name: name(phase.event) })
                            "
                            @click="toggle(phase.event.event_id)"
                          >
                            <FontAwesomeIcon
                              :icon="
                                expanded.includes(phase.event.event_id)
                                  ? faChevronUp
                                  : faChevronDown
                              "
                              class="size-4"
                              aria-hidden="true"
                            />
                          </button>
                        </NeTableCell>
                        <NeTableCell :data-label="t('agents.monitoring.phase')">
                          <div>
                            <p class="text-primary-neutral">{{ name(phase.event) }}</p>
                            <p
                              v-for="line in details(phase.event)"
                              :key="line"
                              class="text-tertiary-neutral wrap-anywhere"
                            >
                              {{ line }}
                            </p>
                          </div>
                        </NeTableCell>
                        <NeTableCell
                          :data-label="t('agents.monitoring.start')"
                          class="whitespace-nowrap"
                        >
                          {{ start(phase.event) }}
                        </NeTableCell>
                        <NeTableCell
                          :data-label="t('agents.monitoring.duration')"
                          class="whitespace-nowrap"
                        >
                          {{
                            phase.event.duration_ms != null
                              ? duration(phase.event.duration_ms, lang)
                              : '-'
                          }}
                        </NeTableCell>
                        <NeTableCell :data-label="t('common.status')">
                          <StatusBadge v-if="phase.event.status" :status="phase.event.status" />
                          <template v-else>-</template>
                        </NeTableCell>
                      </NeTableRow>
                      <template v-if="expanded.includes(phase.event.event_id)">
                        <NeTableRow v-for="child in phase.children" :key="child.event_id">
                          <NeTableCell data-label="" class="w-px pr-0! max-xl:hidden" />
                          <NeTableCell :data-label="t('agents.monitoring.phase')">
                            <div>
                              <p class="text-primary-neutral">{{ name(child) }}</p>
                              <p
                                v-for="line in details(child)"
                                :key="line"
                                class="text-tertiary-neutral wrap-anywhere"
                              >
                                {{ line }}
                              </p>
                            </div>
                          </NeTableCell>
                          <NeTableCell
                            :data-label="t('agents.monitoring.start')"
                            class="whitespace-nowrap"
                          >
                            {{ start(child) }}
                          </NeTableCell>
                          <NeTableCell
                            :data-label="t('agents.monitoring.duration')"
                            class="whitespace-nowrap"
                          >
                            {{
                              child.duration_ms != null ? duration(child.duration_ms, lang) : '-'
                            }}
                          </NeTableCell>
                          <NeTableCell :data-label="t('common.status')">
                            <StatusBadge v-if="child.status" :status="child.status" />
                          </NeTableCell>
                        </NeTableRow>
                      </template>
                    </template>
                    <NeTableRow v-if="!traceLoading && !phases.length">
                      <NeTableCell data-label="" />
                      <NeTableCell :data-label="t('agents.monitoring.phase')">
                        <span class="text-tertiary-neutral">{{ t('agents.no_results') }}</span>
                      </NeTableCell>
                    </NeTableRow>
                  </NeTableBody>
                </NeTable>
              </div>
              <NeButton
                v-if="hasNextPage"
                kind="tertiary"
                class="mt-3"
                :loading="loadingMore"
                @click="loadMore"
              >
                {{ t('agents.monitoring.load_more') }}
              </NeButton>
            </section>
            <section data-testid="trace-usage">
              <NeHeading tag="h5">{{ t('agents.monitoring.usage') }}</NeHeading>
              <p class="text-tertiary-neutral mt-1 mb-3 max-w-2xl">
                {{ t('agents.monitoring.usage_help') }}
              </p>
              <p v-if="!run.usage" class="text-tertiary-neutral">
                {{ t('agents.monitoring.usage_unavailable') }}
              </p>
              <template v-else>
                <p v-if="!run.usage_complete" class="text-tertiary-neutral mb-3">
                  {{ t('agents.monitoring.usage_partial') }}
                </p>
                <div class="grid grid-cols-1 gap-6 sm:grid-cols-2 xl:grid-cols-4">
                  <CounterCard
                    v-for="[key, value] in usage"
                    :key="key"
                    :title="t(`agents.monitoring.usage_keys.${key}`)"
                    :value="formatNumber(value, lang) + (key === 'live_seconds' ? ' s' : '')"
                  />
                </div>
              </template>
            </section>
          </div>
        </AppExpandable>
      </section>
    </div>
  </div>
</template>
