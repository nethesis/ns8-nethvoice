<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, useId, useTemplateRef, watch } from 'vue'
import { useElementSize, useEventListener } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import {
  NeButton,
  NeCard,
  NeEmptyState,
  NeListbox,
  NeSkeleton,
  type NeListboxOption,
} from '@nethesis/vue-components'
import { faChartLine, faPhoneSlash, faUsers } from '@fortawesome/free-solid-svg-icons'
import { faEmptySet } from '@nethesis/nethesis-solid-svg-icons'
import {
  VisArea,
  VisAxis,
  VisCrosshair,
  VisPlotband,
  VisTooltip,
  VisXYContainer,
} from '@unovis/vue'
import { AxisType, CurveType, type XYContainer } from '@unovis/ts'
import LoadError from '@/components/common/LoadError.vue'
import DashboardCardTitle from './DashboardCardTitle.vue'
import {
  CALLS_RANGE_HOURS,
  CALLS_RANGES,
  isCallsRange,
  isHistoryPartial,
  readCallsRange,
  saveCallsRange,
  type CallsHistory,
  type CallsRange,
} from '@/lib/dashboard/calls'
import {
  formatCallCount,
  formatDateTime,
  formatPeriod,
  formatPointTime,
  formatTimeTick,
  getIntegerTicks,
  getMaxTicks,
  getPeriodDomain,
  getTimeTicks,
  getVisiblePoints,
  getZoomDomain,
  keepZoom,
  MIN_DRAG_DISTANCE,
  panZoom,
  scaleZoom,
  splitIntoSegments,
  summarizeSeries,
  type TimeDomain,
} from '@/lib/dashboard/chart'
import {
  escapeHtml,
  groupQueues,
  summarizeQueues,
  type QueueRow,
  type QueueSeries,
} from '@/lib/dashboard/queues'
import { useLoginStore } from '@/stores/login'

const CHART_HEIGHT = 304
const AREA_OPACITY = 0.85
const ZOOM_IN_FACTOR = 0.5
const ZOOM_OUT_FACTOR = 2
const PAN_RATIO = 0.25
const COMPACT_PERIOD_WIDTH = 480

const RANGE_LABELS: Record<CallsRange, string> = {
  '24h': 'dashboard.hourly_calls.range.last_24_hours',
  '7d': 'dashboard.hourly_calls.range.last_7_days',
  '15d': 'dashboard.hourly_calls.range.last_15_days',
}

type Drag = { pointerId: number; startX: number; from: number; to: number; moved: boolean }

const {
  history,
  loading = false,
  error = null,
} = defineProps<{
  history?: CallsHistory
  loading?: boolean
  error?: unknown
}>()

const emit = defineEmits<{ retry: [] }>()

const { t, locale } = useI18n()

const loginStore = useLoginStore()

const hintId = useId()

const queueChart = computed(() => groupQueues(history?.queues ?? []))

const series = computed<QueueRow[]>(() => queueChart.value.rows)

const queueSeries = computed<QueueSeries[]>(() => queueChart.value.series)

const dataDomain = computed<TimeDomain>(() => [
  series.value[0]?.time ?? 0,
  series.value.at(-1)?.time ?? 1,
])

const range = ref<CallsRange>(readCallsRange(loginStore.username))

watch(
  () => loginStore.username,
  (username) => {
    range.value = readCallsRange(username)
  },
)

const periodDomain = computed(() =>
  getPeriodDomain(dataDomain.value, CALLS_RANGE_HOURS[range.value]),
)

const zoom = ref<TimeDomain | null>(null)

watch(periodDomain, (domain) => {
  zoom.value = keepZoom(zoom.value, domain)
})

const visibleDomain = computed(() => zoom.value ?? periodDomain.value)

const visibleSeries = computed(() => getVisiblePoints(series.value, visibleDomain.value))

const segments = computed(() => splitIntoSegments(visibleSeries.value))

const total = computed(
  () => summarizeSeries(getVisiblePoints(series.value, periodDomain.value)).total,
)

const CUSTOM_RANGE = 'custom'

const rangeOptions = computed<NeListboxOption[]>(() => [
  ...CALLS_RANGES.map((id) => ({ id, label: t(RANGE_LABELS[id]) })),
  ...(zoom.value
    ? [{ id: CUSTOM_RANGE, label: t('dashboard.hourly_calls.range.custom'), disabled: true }]
    : []),
])

const selectedRange = computed<string>({
  get: () => (zoom.value ? CUSTOM_RANGE : range.value),
  set: (id) => {
    if (isCallsRange(id) && (zoom.value || id !== range.value)) {
      zoom.value = null
      range.value = id
      saveCallsRange(id, loginStore.username)
    }
  },
})

const OPEN_KEYS = ['Enter', ' ', 'ArrowDown', 'ArrowUp']

function openRangesWithClick(event: KeyboardEvent) {
  const button = event.target

  if (
    button instanceof HTMLButtonElement &&
    button.getAttribute('aria-expanded') === 'false' &&
    OPEN_KEYS.includes(event.key)
  ) {
    event.preventDefault()
    event.stopPropagation()
    button.click()
  }
}

const summary = computed(() => summarizeSeries(visibleSeries.value))

const queueSummaries = computed(() => summarizeQueues(queueChart.value, visibleSeries.value))

const queueLabel = (queue: QueueSeries) =>
  queue.queueCount > 1
    ? t('dashboard.hourly_calls.other_queues', { count: queue.queueCount })
    : queue.name
      ? t('dashboard.hourly_calls.queue_label', { name: queue.name, number: queue.id })
      : t('dashboard.hourly_calls.queue_number', { number: queue.id })

const period = computed(() => formatPeriod(visibleDomain.value, locale.value))

const availableFrom = computed(() =>
  history && history.historyStart !== null && isHistoryPartial(history)
    ? formatDateTime(history.historyStart, locale.value)
    : '',
)

const chartElement = useTemplateRef<HTMLElement>('chart')
const container = useTemplateRef<{ component?: XYContainer<QueueRow> }>('container')
const { width: chartWidth } = useElementSize(chartElement)

const shownPeriod = computed(() =>
  formatPeriod(
    visibleDomain.value,
    locale.value,
    chartWidth.value > 0 && chartWidth.value < COMPACT_PERIOD_WIDTH,
  ),
)

const xTicks = computed(() =>
  getTimeTicks(
    visibleSeries.value.map((point) => point.time),
    getMaxTicks(chartWidth.value),
  ),
)

const yTicks = computed(() => getIntegerTicks(summary.value.peak?.calls ?? 0))

const yDomain = computed<[number, number]>(() => [0, yTicks.value.at(-1) ?? 1])

const formatTick = (time: number | Date) => formatTimeTick(Number(time), locale.value)

const formatAxisCalls = (calls: number | Date) =>
  new Intl.NumberFormat(locale.value).format(Number(calls))

const summaryText = computed(() => {
  const { total, peak } = summary.value

  return peak
    ? t('dashboard.hourly_calls.summary', {
        period: period.value,
        total: formatCallCount(total, locale.value),
        time: formatPointTime(peak.time, locale.value),
        calls: formatCallCount(peak.calls, locale.value),
      })
    : t('dashboard.hourly_calls.no_calls')
})

const announcement = ref('')

watch([zoom, range], () => {
  announcement.value = summaryText.value
})

const drag = ref<Drag | null>(null)

const selection = computed(() =>
  drag.value?.moved
    ? {
        from: Math.min(drag.value.from, drag.value.to),
        to: Math.max(drag.value.from, drag.value.to),
      }
    : null,
)

const timeAt = (clientX: number, clamp: boolean): number | null => {
  const plot = container.value?.component?.components[0]
  const matrix = plot?.g.node()?.getScreenCTM()

  if (!plot || !matrix) {
    return null
  }
  const [left, right] = plot.xScale.range()
  const x = (clientX - matrix.e) / matrix.a

  if (!clamp && (x < left || x > right)) {
    return null
  }
  return Number(plot.xScale.invert(Math.min(Math.max(x, left), right)))
}

function onPointerDown(event: PointerEvent) {
  const time = event.button === 0 ? timeAt(event.clientX, false) : null

  if (time !== null) {
    drag.value = {
      pointerId: event.pointerId,
      startX: event.clientX,
      from: time,
      to: time,
      moved: false,
    }
  }
}

function onPointerMove(event: PointerEvent) {
  if (drag.value?.pointerId !== event.pointerId) {
    return
  }
  drag.value.to = timeAt(event.clientX, true) ?? drag.value.to
  drag.value.moved ||= Math.abs(event.clientX - drag.value.startX) >= MIN_DRAG_DISTANCE
}

function onPointerUp(event: PointerEvent) {
  if (drag.value?.pointerId !== event.pointerId) {
    return
  }
  if (selection.value) {
    zoom.value = getZoomDomain(selection.value.from, selection.value.to, periodDomain.value)
  }
  drag.value = null
}

function cancelDrag(event: PointerEvent) {
  if (drag.value?.pointerId === event.pointerId) {
    drag.value = null
  }
}

useEventListener(window, 'pointermove', onPointerMove)
useEventListener(window, 'pointerup', onPointerUp)
useEventListener(window, 'pointercancel', cancelDrag)

function resetZoom() {
  zoom.value = null
}

function resetZoomFromButton() {
  resetZoom()
  chartElement.value?.focus()
}

const KEY_ZOOMS: Record<string, (domain: TimeDomain) => TimeDomain | null | undefined> = {
  '+': (domain) => scaleZoom(domain, ZOOM_IN_FACTOR, periodDomain.value),
  '=': (domain) => scaleZoom(domain, ZOOM_IN_FACTOR, periodDomain.value),
  '-': (domain) => scaleZoom(domain, ZOOM_OUT_FACTOR, periodDomain.value),
  _: (domain) => scaleZoom(domain, ZOOM_OUT_FACTOR, periodDomain.value),
  ArrowLeft: (domain) => (zoom.value ? panZoom(domain, -PAN_RATIO, periodDomain.value) : undefined),
  ArrowRight: (domain) => (zoom.value ? panZoom(domain, PAN_RATIO, periodDomain.value) : undefined),
  Escape: () => (zoom.value && !drag.value ? null : undefined),
}

function onKeydown(event: KeyboardEvent) {
  const next =
    event.ctrlKey || event.metaKey || event.altKey
      ? undefined
      : KEY_ZOOMS[event.key]?.(visibleDomain.value)

  if (event.key === 'Escape' && drag.value) {
    event.preventDefault()
    drag.value = null
  } else if (next !== undefined) {
    event.preventDefault()
    zoom.value = next
  }
}

const getTime = (row: QueueRow) => row.time

const stackedCalls = computed(() =>
  queueSeries.value.map((_, index) => (row: QueueRow) => row.values[index] ?? 0),
)

const getColor = (_: QueueRow[], index: number) => queueSeries.value[index]?.color

const getCrosshairColor = (_: QueueRow, index: number) => queueSeries.value[index]?.color

const swatch = (color: string, width: number, height: number) =>
  `<svg width="${width}" height="${height}" aria-hidden="true" class="shrink-0"><rect width="${width}" height="${height}" rx="1" fill="${color}" /></svg>`

const describePoint = (row: QueueRow) => {
  const time = `<div class="text-secondary-neutral">${formatPointTime(row.time, locale.value)}</div>`

  if (row.calls === null) {
    return `${time}<div class="font-medium">${escapeHtml(t('dashboard.hourly_calls.tooltip_no_data'))}</div>`
  }
  const queues = queueSeries.value
    .map((queue, index) => ({ queue, calls: row.values[index] ?? 0 }))
    .reverse()
    .map(
      ({ queue, calls }) =>
        `<li class="flex items-center gap-2">${swatch(queue.color, 12, 3)}<span class="font-medium tabular-nums">${formatCallCount(calls, locale.value)}</span> <span class="text-secondary-neutral">${escapeHtml(queueLabel(queue))}</span></li>`,
    )
    .join('')
  const total = escapeHtml(
    t('dashboard.hourly_calls.tooltip_calls', { calls: formatCallCount(row.calls, locale.value) }),
  )

  return `${time}<div class="font-medium">${total}</div><ul class="mt-1 flex flex-col gap-1" data-testid="hourly-chart-tooltip-queues">${queues}</ul>`
}
</script>

<template>
  <NeCard class="dashboard-hourly-card" data-testid="hourly-calls-card">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 sm:pr-8">
      <h3 class="flex pr-8 leading-6 sm:pr-0">
        <slot name="handle" />
        <DashboardCardTitle :title="$t('dashboard.hourly_calls.title')" :icon="faChartLine" />
      </h3>
      <div
        v-if="!loading && history && history.historyStart !== null"
        class="relative ml-auto flex flex-wrap items-center justify-end gap-2 sm:-my-1.5"
      >
        <NeButton
          v-if="zoom"
          kind="tertiary"
          size="sm"
          class="shrink-0"
          data-testid="hourly-calls-reset-zoom"
          @click="resetZoomFromButton"
        >
          {{ $t('dashboard.hourly_calls.reset_zoom') }}
        </NeButton>
        <div
          class="w-max min-w-44 shrink-0 [&_button]:text-sm [&_button]:whitespace-nowrap [&_label]:sr-only"
          data-testid="hourly-calls-range"
          @keydown.capture="openRangesWithClick"
        >
          <NeListbox
            v-model="selectedRange"
            :label="$t('dashboard.hourly_calls.period')"
            :options="rangeOptions"
            :no-options-label="$t('ne_combobox.no_options_label')"
            :optional-label="$t('common.optional')"
          />
        </div>
      </div>
    </div>
    <div class="flex flex-col gap-4">
      <p
        v-if="!loading && availableFrom"
        class="text-tertiary-neutral text-sm"
        data-testid="hourly-calls-available-from"
      >
        {{ $t('dashboard.hourly_calls.available_from', { time: availableFrom }) }}
      </p>
      <LoadError
        v-if="error && !loading"
        :error="error"
        :title="$t('dashboard.cannot_load_calls_per_hour')"
        :server-detail="false"
        @retry="emit('retry')"
      />
      <p
        v-if="zoom && !loading && history && history.historyStart !== null"
        class="text-secondary-neutral text-sm"
        data-testid="hourly-calls-period"
      >
        {{ shownPeriod }}
      </p>
      <NeSkeleton v-if="loading" :lines="10" class="w-full" />
      <template v-else-if="!history">
        <p
          v-if="!error"
          class="text-tertiary-neutral py-6 text-center text-sm"
          data-testid="hourly-calls-unavailable"
        >
          {{ $t('dashboard.not_available') }}
        </p>
      </template>
      <NeEmptyState
        v-else-if="history.historyStart === null"
        data-testid="hourly-calls-no-data"
        :title="$t('dashboard.hourly_calls.no_data')"
        :description="$t('dashboard.hourly_calls.no_data_description')"
        :icon="faEmptySet"
      />
      <NeEmptyState
        v-else-if="history.queues.length === 0 && history.queueCount === 0"
        data-testid="hourly-calls-no-queues"
        :title="$t('dashboard.hourly_calls.no_queues')"
        :description="$t('dashboard.hourly_calls.no_queues_description')"
        :icon="faUsers"
      />
      <NeEmptyState
        v-else-if="total === 0"
        data-testid="hourly-calls-empty"
        :title="$t('dashboard.hourly_calls.no_calls')"
        :description="$t('dashboard.hourly_calls.no_calls_description')"
        :icon="faPhoneSlash"
      />
      <div v-else class="flex flex-col gap-6">
        <div class="flex flex-col gap-2">
          <div
            ref="chart"
            role="img"
            tabindex="0"
            :aria-label="summaryText"
            :aria-describedby="hintId"
            class="dashboard-hourly-chart peer focus-visible:ring-primary-500 dark:focus-visible:ring-primary-300 dark:focus-visible:ring-offset-primary-950 w-full cursor-crosshair touch-pan-y touch-pinch-zoom rounded-sm select-none focus:outline-hidden focus-visible:ring-2 focus-visible:ring-offset-2"
            data-testid="hourly-chart"
            @pointerdown="onPointerDown"
            @dblclick="resetZoom"
            @keydown="onKeydown"
          >
            <VisXYContainer
              ref="container"
              :height="CHART_HEIGHT"
              :x-domain="visibleDomain"
              :y-domain="yDomain"
              aria-hidden="true"
            >
              <VisArea
                v-for="segment in segments"
                :key="segment[0].time"
                :data="segment"
                :x="getTime"
                :y="stackedCalls"
                :color="getColor"
                :opacity="AREA_OPACITY"
                :curve-type="CurveType.MonotoneX"
                :line="true"
                line-color="var(--elevation-0)"
                :line-width="1"
              />
              <VisAxis
                type="x"
                :tick-values="xTicks"
                :tick-format="formatTick"
                :grid-line="false"
                :tick-line="false"
              />
              <VisAxis
                type="y"
                :tick-values="yTicks"
                :tick-format="formatAxisCalls"
                :domain-line="false"
                :tick-line="false"
              />
              <VisCrosshair
                :data="visibleSeries"
                :x="getTime"
                :yStacked="stackedCalls"
                :template="describePoint"
                :color="getCrosshairColor"
              />
              <VisTooltip />
              <VisPlotband
                v-if="selection"
                :axis="AxisType.X"
                :from="selection.from"
                :to="selection.to"
                :duration="0"
              />
            </VisXYContainer>
          </div>
          <p
            :id="hintId"
            class="text-tertiary-neutral sr-only text-sm peer-focus-visible:not-sr-only"
            data-testid="hourly-chart-hint"
          >
            {{ $t('dashboard.hourly_calls.zoom_hint') }}
          </p>
          <p class="sr-only" aria-live="polite" data-testid="hourly-chart-announcement">
            {{ announcement }}
          </p>
        </div>
        <ul
          class="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 py-3"
          :aria-label="$t('dashboard.hourly_calls.legend_label')"
          data-testid="hourly-chart-legend"
        >
          <li
            v-for="queue in queueSummaries"
            :key="queue.id"
            class="flex min-w-0 items-center gap-2.5"
            :data-testid="`hourly-chart-legend-${queue.id}`"
          >
            <svg width="24" height="16" aria-hidden="true" class="shrink-0">
              <rect width="24" height="16" rx="2" :fill="queue.color" :opacity="AREA_OPACITY" />
            </svg>
            <span class="text-primary-neutral truncate font-medium">{{ queueLabel(queue) }}</span>
            <span class="text-tertiary-neutral text-sm tabular-nums">
              {{ formatCallCount(queue.total, locale) }}
            </span>
          </li>
        </ul>
        <table class="sr-only" data-testid="hourly-chart-table">
          <caption>
            {{
              $t('dashboard.hourly_calls.table_caption', { period })
            }}
          </caption>
          <thead>
            <tr>
              <th scope="col">{{ $t('dashboard.hourly_calls.table_queue') }}</th>
              <th scope="col">{{ $t('dashboard.hourly_calls.table_calls') }}</th>
              <th scope="col">{{ $t('dashboard.hourly_calls.table_peak') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="queue in queueSummaries" :key="queue.id">
              <th scope="row">{{ queueLabel(queue) }}</th>
              <td>{{ formatCallCount(queue.total, locale) }}</td>
              <td>
                {{
                  queue.peak
                    ? $t('dashboard.hourly_calls.table_peak_value', {
                        time: formatPointTime(queue.peak.time, locale),
                        calls: formatCallCount(queue.peak.calls, locale),
                      })
                    : '-'
                }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </NeCard>
</template>

<style scoped>
.dashboard-hourly-card {
  --queue-chart-1: var(--color-indigo-500);
  --queue-chart-2: var(--color-orange-500);
  --queue-chart-3: var(--color-emerald-600);
  --queue-chart-4: var(--color-pink-400);
  --queue-chart-5: var(--color-sky-600);
  --queue-chart-6: var(--color-yellow-500);
  --queue-chart-other: var(--color-gray-400);
}

:global(.dark) .dashboard-hourly-card {
  --queue-chart-1: var(--color-indigo-400);
  --queue-chart-5: var(--color-sky-500);
  --queue-chart-other: var(--color-gray-500);
}

.dashboard-hourly-chart {
  --vis-font-family: inherit;
  --vis-axis-font-family: inherit;
  --vis-axis-tick-label-color: var(--tertiary-neutral);
  --vis-axis-tick-label-font-size: var(--text-xs);
  --vis-axis-tick-label-weight: 400;
  --vis-axis-grid-color: var(--border-secondary);
  --vis-axis-domain-color: var(--border-secondary);
  --vis-tooltip-background-color: var(--elevation-0);
  --vis-tooltip-border-color: var(--border-secondary);
  --vis-tooltip-text-color: var(--primary-neutral);
  --vis-crosshair-line-stroke-color: var(--border-secondary);
  --vis-crosshair-circle-stroke-color: var(--elevation-0);
  --vis-plotband-color: color-mix(in oklab, var(--accent-indigo) 20%, transparent);
}
</style>
