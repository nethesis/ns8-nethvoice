<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import { onBeforeRouteLeave, useRoute, useRouter } from "vue-router";
import { useQuery } from "@tanstack/vue-query";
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
} from "@nethesis/vue-components";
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
} from "@fortawesome/free-solid-svg-icons";
import { useI18n } from "vue-i18n";
import { useLoadError } from "../composables/useLoadError";
import { auth, errorCode, request } from "../api";
import { useMonitoringList } from "../stores/monitoringList";
import PageHeader from "../components/PageHeader.vue";
import MessageActivity from "../components/MessageActivity.vue";
import CounterCard from "../components/CounterCard.vue";
import AppEmptyState from "../components/AppEmptyState.vue";
import StatusBadge from "../components/StatusBadge.vue";
import AppExpandable from "../components/AppExpandable.vue";
import {
  duration,
  formatDateTime,
  formatDay,
  formatNumber,
  formatPercent,
  phoneNumber,
  runErrorReason,
} from "../monitoring";
import type {
  Catalog,
  MonitoringHealth,
  MonitoringSummary,
  Performance,
  Run,
} from "../types";
type Option = { id: string; label: string };
const { t, te, locale } = useI18n(),
  loadError = useLoadError(),
  route = useRoute(),
  router = useRouter(),
  list = useMonitoringList();
// Set only when coming back from the details of a call.
const saved = list.saved;
list.saved = undefined;
const lang = computed(() => String(locale.value));
const filterLabels = computed(() => ({
  clearFilterLabel: t("clearSelection"),
  openMenuAriaLabel: t("openFilter"),
  noOptionsLabel: t("noOptions"),
  moreOptionsHiddenLabel: t("moreOptions"),
  clearSearchLabel: t("clear"),
}));
const paginatorLabels = computed(() => ({
  previousLabel: t("previousPage"),
  nextLabel: t("nextPage"),
  navPaginationLabel: t("pagination"),
  rangeOfTotalLabel: t("rangeOfTotal"),
  pageSizeLabel: t("pageSize"),
}));

// Page filters: they apply to the counters, the calls and the daily outcomes.
const periodOptions = computed<Option[]>(() => [
  { id: "default", label: t("monitoring.availableHistory") },
  { id: "1", label: t("monitoring.lastDay") },
  { id: "7", label: t("monitoring.last7") },
  { id: "30", label: t("monitoring.last30") },
  { id: "90", label: t("monitoring.last90") },
  { id: "custom", label: t("monitoring.custom") },
]);
const periodFilter = ref<Option[]>(saved?.periodFilter ?? []);
const period = computed(() => periodFilter.value[0]?.id || "default");
const from = ref(saved?.from ?? ""),
  to = ref(saved?.to ?? "");
const initialAgent =
  typeof route.query.agent_id === "string" ? route.query.agent_id : "";
const agentFilter = ref<Option[]>(
  saved?.agentFilter ??
    (initialAgent ? [{ id: initialAgent, label: initialAgent }] : []),
);
const providerFilter = ref<Option[]>(saved?.providerFilter ?? []);
const outcomeFilter = ref<Option[]>(saved?.outcomeFilter ?? []);
const page = ref(saved?.page ?? 1);
// The API pages the calls by 25 unless it supports page_size.
const pageSize = ref(saved?.pageSize ?? 25);
const search = ref(saved?.search ?? ""),
  debouncedSearch = ref(search.value.trim());
watch(search, (value, _, cleanup) => {
  const timer = setTimeout(() => {
    debouncedSearch.value = value.trim();
  }, 300);
  cleanup(() => clearTimeout(timer));
});
const windowEnd = ref(new Date());
const ids = (options: Option[]) => options.map((o) => o.id).join(",");
const common = computed(() => {
  const filters: Record<string, string> = {};
  if (agentFilter.value.length) filters.agent_id = ids(agentFilter.value);
  if (providerFilter.value.length) filters.provider = ids(providerFilter.value);
  if (period.value === "custom") {
    if (from.value)
      filters.from = new Date(from.value + "T00:00:00").toISOString();
    if (to.value) filters.to = new Date(to.value + "T23:59:59").toISOString();
  } else if (period.value !== "default") {
    const start = new Date(
      windowEnd.value.getTime() - Number(period.value) * 86400000,
    );
    start.setUTCMinutes(0, 0, 0);
    filters.from = start.toISOString();
  }
  return filters;
});
const validRange = computed(
  () =>
    period.value !== "custom" ||
    (!!from.value && !!to.value && from.value <= to.value),
);
const pageFiltersChanged = computed(
  () =>
    period.value !== "default" ||
    !!agentFilter.value.length ||
    !!providerFilter.value.length,
);
const runFilters = computed(() => ({
  ...common.value,
  page: page.value,
  ...(pageSize.value !== 25 ? { page_size: String(pageSize.value) } : {}),
  ...(debouncedSearch.value ? { query: debouncedSearch.value } : {}),
  ...(outcomeFilter.value.length ? { outcome: ids(outcomeFilter.value) } : {}),
}));
// Compare the values: the filters can emit the same selection again.
watch(
  () => JSON.stringify({ ...runFilters.value, page: 0 }),
  () => {
    page.value = 1;
  },
);

const catalog = useQuery({
  queryKey: ["catalog"],
  queryFn: () => request<Catalog>("GET", "/catalog"),
});
const profiles = useQuery({
  queryKey: ["monitoring-agents"],
  queryFn: () =>
    request<{
      items: { agent_id: string; name: string; agent_type?: string }[];
    }>("GET", "/profiles"),
});
// Daily buckets follow the browser time zone, like the times of the calls.
const timeZone = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
})();
const summary = useQuery({
  queryKey: ["monitoring-summary", common],
  queryFn: async () => {
    if (timeZone) {
      try {
        const data = await request<MonitoringSummary>(
          "GET",
          "/monitoring/summary",
          undefined,
          { ...common.value, timezone: timeZone },
        );
        return { ...data, utcDays: timeZone === "UTC" };
      } catch (error) {
        if (
          ![
            "invalid_monitoring_timezone",
            "monitoring_timezone_unavailable",
          ].includes(errorCode(error))
        )
          throw error;
      }
    }
    const data = await request<MonitoringSummary>(
      "GET",
      "/monitoring/summary",
      undefined,
      common.value,
    );
    return { ...data, utcDays: true };
  },
  enabled: validRange,
  refetchInterval: 30000,
});
const health = useQuery({
  queryKey: ["monitoring-health"],
  queryFn: () => request<MonitoringHealth>("GET", "/monitoring/health"),
  refetchInterval: 30000,
});
// Search terms can be phone numbers: they go in the request body, not in the URL.
const runs = useQuery({
  queryKey: ["runs", runFilters],
  queryFn: () =>
    runFilters.value.query
      ? request<RunPage>("POST", "/runs/search", runFilters.value)
      : request<RunPage>("GET", "/runs", undefined, runFilters.value),
  enabled: validRange,
  refetchInterval: 30000,
});

// The calls can become fewer than the ones before the current page.
watch(
  () => runs.data.value,
  (data) => {
    if (data && !data.items?.length && page.value > 1) page.value = 1;
  },
  { immediate: true },
);

type RunPage = {
  items: Run[];
  has_more: boolean;
  total?: number;
  page_size?: number;
};
// NePaginator needs the number of calls. The API returns it as `total`
// when it can; otherwise the summary counts the same filters, except the
// search terms, so a search without a total keeps Previous and Next.
const runsTotal = computed<number | undefined>(() => {
  const data = runs.data.value;
  if (typeof data?.total === "number") return data.total;
  const counts = summary.data.value;
  if (!counts?.coverage || debouncedSearch.value) return undefined;
  if (!outcomeFilter.value.length) return counts.coverage.total_runs;
  const wanted = outcomeFilter.value.map((o) => o.id);
  return counts.outcomes
    .filter((o) => wanted.includes(o.outcome))
    .reduce((sum, o) => sum + o.count, 0);
});
const pageSizes = computed(() =>
  typeof runs.data.value?.page_size === "number" ? [10, 25, 50, 100] : [25],
);

const agentOptions = computed<Option[]>(() =>
  (profiles.data.value?.items || [])
    .filter((a) => a.agent_type !== "cleverai")
    .map((a) => ({ id: a.agent_id, label: a.name })),
);
watch(agentOptions, (options) => {
  const named = agentFilter.value.map(
    (s) => options.find((o) => o.id === s.id) || s,
  );
  if (named.some((o, i) => o.label !== agentFilter.value[i].label))
    agentFilter.value = named;
});
const providerOptions = computed<Option[]>(() => [
  { id: "openai", label: "OpenAI" },
  ...(catalog.data.value?.sip_lab_enabled ||
  providerFilter.value.some((o) => o.id === "grok")
    ? [{ id: "grok", label: "Grok" }]
    : []),
]);
const outcomes = [
  "running",
  "completed",
  "transferred",
  "ended_by_agent",
  "fallback",
  "failed",
  "interrupted",
];
const outcomeOptions = computed<Option[]>(() =>
  outcomes.map((id) => ({ id, label: t("runOutcomes." + id) })),
);
function resetFilters() {
  periodFilter.value = [];
  from.value = "";
  to.value = "";
  agentFilter.value = [];
  providerFilter.value = [];
}
function resetRunFilters() {
  search.value = "";
  debouncedSearch.value = "";
  outcomeFilter.value = [];
}

const outcomeCount = (value: string) =>
  Number(
    summary.data.value?.outcomes?.find((o) => o.outcome === value)?.count || 0,
  );
function share(count: number) {
  const total = summary.data.value?.coverage.total_runs || 0;
  return total
    ? t("monitoringPage.shareOfCalls", {
        percent: formatPercent(count, total, lang.value),
      })
    : "";
}
const kpis = computed(() => {
  const coverage = summary.data.value?.coverage;
  if (!coverage) return [];
  const completed = outcomeCount("completed");
  const transferred = outcomeCount("transferred");
  const failures = outcomeCount("fallback") + outcomeCount("failed");
  return [
    {
      id: "total",
      label: t("monitoringPage.calls"),
      value: coverage.total_runs,
      icon: faPhone,
      note: "",
    },
    {
      id: "completed",
      label: t("monitoringPage.completed"),
      value: completed,
      icon: faCircleCheck,
      note: share(completed),
    },
    {
      id: "transferred",
      label: t("monitoringPage.transferred"),
      value: transferred,
      icon: faArrowRightArrowLeft,
      note: share(transferred),
    },
    {
      id: "failures",
      label: t("monitoringPage.fallbacksFailures"),
      value: failures,
      icon: faTriangleExclamation,
      note: share(failures),
    },
  ].map((kpi) => ({ ...kpi, value: formatNumber(kpi.value, lang.value) }));
});
const performance = computed(() =>
  (
    [
      ["run_duration", faStopwatch],
      ["setup_duration", faPlug],
      ["first_output", faVolumeHigh],
    ] as const
  ).map(([metric, icon]) => {
    const value = summary.data.value?.latencies?.[metric];
    const samples = value?.samples || 0;
    return {
      id: metric,
      label: t("monitoringPage.metrics." + metric),
      value: duration(value?.p95_ms, lang.value),
      icon,
      note: t("monitoringPage.measuredCalls", { count: samples }, samples),
      tooltip:
        metric === "first_output" ? t("monitoringPage.firstAnswerHelp") : "",
    };
  }),
);
const dayColumns = [
  "completed",
  "transferred",
  "fallback",
  "failed",
  "interrupted",
  "ended_by_agent",
];
const days = computed(() => {
  const rows = new Map<string, Record<string, number> & { total: number }>();
  for (const item of summary.data.value?.trends || []) {
    const row = rows.get(item.day) || { total: 0 };
    row.total += Number(item.count);
    row[item.outcome] = (row[item.outcome] || 0) + Number(item.count);
    rows.set(item.day, row);
  }
  return [...rows.entries()].map(([day, row]) => ({
    day,
    label: formatDay(
      day,
      lang.value,
      summary.data.value?.resolution === "month",
    ),
    row,
  }));
});
const phaseOrder = [
  "snapshot",
  "admission",
  "binding",
  "routing_context",
  "origination",
  "webhook_wait",
  "provider_accept",
  "provider_answer",
  "provider_sideband",
  "media_bridge",
  "media_prepare",
  "provider_start",
  "provider_stream",
  "greeting",
  "provider_audio",
  "response",
  "tool",
  "transfer",
  "fallback",
  "cleanup",
];
function label(key: string, fallback: string) {
  return te(key) ? t(key) : fallback;
}
function rank(id: string) {
  const index = phaseOrder.indexOf(id);
  return index < 0 ? phaseOrder.length : index;
}
function aggregate(items: Performance[], tools: boolean) {
  const groups = new Map<string, Performance[]>();
  for (const item of tools
    ? items
    : [...items].sort((a, b) => rank(a.id) - rank(b.id)))
    groups.set(item.id, [...(groups.get(item.id) || []), item]);
  return [...groups.entries()].map(([id, rows]) => {
    const count = (row: Performance) =>
      tools ? (row.invocations ?? row.samples) : row.samples;
    const reference =
      rows.find((row) => row.status === "completed" && row.samples) ||
      rows.find((row) => row.samples) ||
      rows[0];
    return {
      id,
      name: label(
        tools
          ? "toolNames." + id.replaceAll(".", "_")
          : "monitoring.phasesMap." + id,
        id,
      ),
      count: rows.reduce((sum, row) => sum + count(row), 0),
      failed: rows
        .filter((row) => row.status === "failed" || row.status === "denied")
        .reduce((sum, row) => sum + count(row), 0),
      p50: duration(reference.p50_ms, lang.value),
      p95: duration(reference.p95_ms, lang.value),
    };
  });
}
const tablePageSize = 5;
const tablePages = ref<Record<string, number>>({ phases: 1, tools: 1 });
const performanceTables = computed(() => [
  {
    id: "phases",
    title: t("monitoring.phases"),
    countLabel: t("monitoring.samples"),
    rows: aggregate(summary.data.value?.phases || [], false),
  },
  {
    id: "tools",
    title: t("monitoring.tools"),
    countLabel: t("monitoring.invocations"),
    rows: aggregate(summary.data.value?.tools || [], true),
  },
]);
watch(performanceTables, (tables) => {
  for (const table of tables) {
    const last = Math.max(1, Math.ceil(table.rows.length / tablePageSize));
    if ((tablePages.value[table.id] || 1) > last)
      tablePages.value[table.id] = last;
  }
});
function pageRows<T>(id: string, rows: T[]) {
  const current = tablePages.value[id] || 1;
  return rows.slice((current - 1) * tablePageSize, current * tablePageSize);
}
const delivery = computed(() => {
  const value = health.data.value;
  if (!value || value.stale) return [];
  const warn = (n?: number) => (n ? "fallback" : "");
  const count = (n?: number) => (n == null ? "—" : formatNumber(n, lang.value));
  const coverage = summary.data.value?.coverage;
  return [
    {
      id: "spool",
      label: t("monitoring.healthKeys.spool_writable"),
      value: t(
        value.spool_writable
          ? "monitoring.spoolWritable"
          : "monitoring.spoolNotWritable",
      ),
      status: value.spool_writable ? "completed" : "failed",
    },
    {
      id: "active",
      label: t("monitoring.healthKeys.active_calls"),
      value: count(value.active_calls),
      status: "",
    },
    {
      id: "pending",
      label: t("monitoring.healthKeys.queue_depth"),
      value: count(value.queue_depth),
      status: warn(value.queue_depth),
    },
    {
      id: "oldest",
      label: t("monitoring.healthKeys.oldest_pending_seconds"),
      value:
        value.oldest_pending_seconds == null
          ? "—"
          : count(value.oldest_pending_seconds) + " s",
      status: warn(value.oldest_pending_seconds),
    },
    {
      id: "dropped",
      label: t("monitoring.healthKeys.dropped"),
      value: count(value.dropped),
      status: warn(value.dropped),
    },
    {
      id: "retries",
      label: t("monitoring.healthKeys.retries"),
      value: count(value.retries),
      status: warn(value.retries),
    },
    {
      id: "signatures",
      label: t("invalidSignatures"),
      value: count(value.invalid_webhook_signatures),
      status: warn(value.invalid_webhook_signatures),
    },
    ...(coverage
      ? [
          {
            id: "partial",
            label: t("monitoringPage.partialCalls"),
            value: count(coverage.partial_runs),
            status: warn(coverage.partial_runs),
          },
          {
            id: "unfinished",
            label: t("monitoringPage.unfinishedCalls"),
            value: count(coverage.incomplete_runs),
            status: warn(coverage.incomplete_runs),
          },
        ]
      : []),
    ...(value.historical_delivery_warning
      ? [
          {
            id: "historical-warning",
            label: t("monitoring.healthKeys.historicalWarning"),
            value: t("monitoring.historicalWarningDetail"),
            status: "",
          },
        ]
      : []),
    {
      id: "last",
      label: t("monitoring.healthKeys.last_write_at"),
      value: value.last_write_at
        ? formatDateTime(value.last_write_at, lang.value)
        : "—",
      status: "",
    },
  ];
});
const healthWarning = computed(
  () =>
    health.data.value?.stale ||
    health.data.value?.degraded ||
    health.data.value?.ari_connected === false,
);
const diagnosticsOpen = ref(false);
// Opening Diagnostics scrolls to it, also from the health notice.
async function showDiagnostics() {
  if (diagnosticsOpen.value) {
    document
      .getElementById("diagnostics")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  diagnosticsOpen.value = true;
}
function reason(run: Run) {
  if (!run.error_code) return "";
  return (
    runErrorReason(run.error_code, t, te) || t("monitoring.runErrors.other")
  );
}
// The call just opened keeps the row hover color until the mouse moves over
// the calls.
const openedRun = ref(saved?.openedRun ?? "");
function rowClass(id: string) {
  if (!openedRun.value) return "";
  // Back can leave the still mouse over another row: only one is highlighted.
  return id === openedRun.value
    ? "bg-gray-100 dark:bg-gray-800"
    : "hover:bg-transparent! dark:hover:bg-transparent!";
}
const runRow = (id: string) =>
  document.querySelector(`[data-run-id="${CSS.escape(id)}"]`);
onBeforeRouteLeave((next) => {
  const id = next.params.id;
  if (typeof id !== "string" || !next.path.startsWith("/activity/")) return;
  list.saved = {
    user: auth.user,
    periodFilter: periodFilter.value,
    from: from.value,
    to: to.value,
    agentFilter: agentFilter.value,
    providerFilter: providerFilter.value,
    outcomeFilter: outcomeFilter.value,
    search: search.value,
    // A search still being typed starts from its first page.
    page: search.value.trim() === debouncedSearch.value ? page.value : 1,
    pageSize: pageSize.value,
    openedRun: id,
    rowTop: runRow(id)?.getBoundingClientRect().top,
    scrollY: window.scrollY,
  };
});
if (saved) {
  const queries = [summary, health, runs];
  // Follow the row, since new calls can move it down the list.
  const align = () => {
    const row = runRow(saved.openedRun);
    if (row && saved.rowTop !== undefined)
      window.scrollBy(0, row.getBoundingClientRect().top - saved.rowTop);
    else if (!row) window.scrollTo(0, saved.scrollY);
  };
  // The list shows the cached calls first, then the first refresh can move the
  // row again. Keep it still until then, unless the user moves the page.
  const inputs = ["wheel", "touchmove", "pointerdown", "keydown"];
  let stopped = false;
  const stop = () => {
    stopped = true;
    unwatch();
    for (const input of inputs) window.removeEventListener(input, stop);
  };
  const unwatch = watch(
    () => [
      queries.some((query) => query.isLoading.value),
      queries.some((query) => query.isFetching.value),
      ...queries.map((query) => query.dataUpdatedAt.value),
    ],
    async ([loading, fetching]) => {
      if (loading) return;
      await nextTick();
      if (stopped) return;
      align();
      if (!fetching) stop();
    },
    { immediate: true, flush: "post" },
  );
  for (const input of inputs)
    window.addEventListener(input, stop, { passive: true });
  onUnmounted(stop);
}
function refresh() {
  windowEnd.value = new Date();
  void summary.refetch();
  void health.refetch();
  void runs.refetch();
}
</script>
<template>
  <PageHeader
    :title="t('activity')"
    :description="t('monitoringPage.description')"
    ><NeButton
      kind="secondary"
      size="lg"
      :loading="summary.isFetching.value || runs.isFetching.value"
      @click="refresh"
      ><template #prefix
        ><FontAwesomeIcon :icon="faArrowsRotate" aria-hidden="true" /></template
      >{{ t("refresh") }}</NeButton
    ></PageHeader
  >
  <div class="mb-6 flex flex-wrap items-center gap-4">
    <NeDropdownFilterV2
      v-model="periodFilter"
      kind="radio"
      :label="t('monitoring.period')"
      :options="periodOptions"
      :show-clear-filter="false"
      v-bind="filterLabels"
    />
    <NeDropdownFilterV2
      v-model="agentFilter"
      kind="checkbox"
      :label="t('monitoringPage.agent')"
      :options="agentOptions"
      v-bind="filterLabels"
    />
    <NeDropdownFilterV2
      v-model="providerFilter"
      kind="checkbox"
      :label="t('provider')"
      :options="providerOptions"
      v-bind="filterLabels"
    />
    <NeButton
      kind="tertiary"
      :disabled="!pageFiltersChanged"
      @click="resetFilters"
      >{{ t("resetFilters") }}</NeButton
    >
  </div>
  <div
    v-if="period === 'custom'"
    class="mb-6 grid max-w-xl grid-cols-1 gap-4 sm:grid-cols-2"
  >
    <NeTextInput v-model="from" type="date" :label="t('monitoring.from')" />
    <NeTextInput v-model="to" type="date" :label="t('monitoring.to')" />
  </div>
  <div class="flex flex-col gap-12">
    <MessageActivity />
    <div
      v-if="
        !validRange ||
        summary.isError.value ||
        runs.isError.value ||
        health.isError.value ||
        healthWarning
      "
      class="flex max-w-3xl flex-col gap-4"
    >
      <NeInlineNotification
        v-if="!validRange"
        kind="warning"
        :title="t('monitoring.invalidRange')"
      />
      <NeInlineNotification
        v-if="
          summary.isError.value || runs.isError.value || health.isError.value
        "
        data-testid="monitoring-request-error"
        kind="error"
        :title="
          loadError(summary.error.value, runs.error.value, health.error.value)
        "
      />
      <NeInlineNotification
        v-if="healthWarning"
        data-testid="monitoring-health-warning"
        kind="warning"
        :title="t('monitoringPage.attentionTitle')"
        :description="
          health.data.value?.stale
            ? t('monitoringPage.staleDescription')
            : t('monitoringPage.attentionDescription')
        "
        :primary-button-label="t('monitoringPage.showDiagnostics')"
        @primary-click="showDiagnostics"
      />
    </div>
    <NeSkeleton v-if="summary.isLoading.value" :lines="4" />
    <section
      v-if="kpis.length"
      :aria-label="t('monitoringPage.overview')"
      class="grid grid-cols-1 gap-6 sm:grid-cols-2 xl:grid-cols-4"
    >
      <CounterCard
        v-for="kpi in kpis"
        :key="kpi.id"
        :title="kpi.label"
        :value="kpi.value"
        :icon="kpi.icon"
        :note="kpi.note"
        :testid="'monitoring-' + kpi.id"
      />
    </section>
    <section>
      <NeHeading tag="h5" class="mb-3">{{
        t("monitoringPage.calls")
      }}</NeHeading>
      <div class="mb-6 flex flex-wrap items-center gap-4">
        <NeTextInput
          v-model="search"
          data-testid="run-search"
          is-search
          :placeholder="t('monitoringPage.search')"
          :clear-search-label="t('clear')"
          class="w-full sm:w-96"
        />
        <NeDropdownFilterV2
          v-model="outcomeFilter"
          kind="checkbox"
          :label="t('monitoringPage.outcome')"
          :options="outcomeOptions"
          v-bind="filterLabels"
        />
        <NeButton
          kind="tertiary"
          :disabled="!search && !outcomeFilter.length"
          @click="resetRunFilters"
          >{{ t("resetFilters") }}</NeButton
        >
      </div>
      <AppEmptyState
        v-if="runs.isSuccess.value && !runs.data.value?.items?.length"
        :icon="faMagnifyingGlass"
        :title="t('monitoringPage.noCalls')"
        :description="t('noResultsHelp')"
        ><NeButton kind="tertiary" size="lg" @click="resetRunFilters">{{
          t("resetFilters")
        }}</NeButton></AppEmptyState
      >
      <NeTable
        v-else
        data-testid="calls-table"
        :aria-label="t('monitoringPage.calls')"
        :loading="runs.isLoading.value"
        :skeleton-columns="7"
        :skeleton-rows="5"
        card-breakpoint="xl"
      >
        <NeTableHead>
          <NeTableHeadCell class="whitespace-nowrap">{{
            t("monitoringPage.started")
          }}</NeTableHeadCell>
          <NeTableHeadCell class="whitespace-nowrap">{{
            t("monitoringPage.caller")
          }}</NeTableHeadCell>
          <NeTableHeadCell class="whitespace-nowrap">{{
            t("monitoringPage.calledNumber")
          }}</NeTableHeadCell>
          <NeTableHeadCell class="whitespace-nowrap">{{
            t("monitoringPage.agent")
          }}</NeTableHeadCell>
          <NeTableHeadCell class="whitespace-nowrap">{{
            t("monitoringPage.outcome")
          }}</NeTableHeadCell>
          <NeTableHeadCell class="whitespace-nowrap">{{
            t("monitoringPage.duration")
          }}</NeTableHeadCell>
          <NeTableHeadCell
            ><span class="sr-only">{{ t("actions") }}</span></NeTableHeadCell
          >
        </NeTableHead>
        <NeTableBody @mousemove="openedRun = ''">
          <NeTableRow
            v-for="run in runs.data.value?.items || []"
            :key="run.run_id"
            :data-run-id="run.run_id"
            :class="rowClass(run.run_id)"
          >
            <NeTableCell :data-label="t('monitoringPage.started')"
              ><span class="inline-block min-w-24 whitespace-normal">{{
                formatDateTime(run.started_at, lang)
              }}</span></NeTableCell
            >
            <NeTableCell :data-label="t('monitoringPage.caller')"
              ><span
                class="inline-block wrap-anywhere whitespace-normal xl:min-w-28"
                data-testid="run-caller"
                >{{ phoneNumber(run.caller_number, run.caller_name) }}</span
              ></NeTableCell
            >
            <NeTableCell :data-label="t('monitoringPage.calledNumber')"
              ><span class="whitespace-nowrap" data-testid="run-called">{{
                phoneNumber(run.called_number)
              }}</span></NeTableCell
            >
            <NeTableCell :data-label="t('monitoringPage.agent')"
              ><span class="text-primary-neutral">{{
                run.agent_name || run.agent_id
              }}</span></NeTableCell
            >
            <NeTableCell :data-label="t('monitoringPage.outcome')"
              ><div class="flex flex-col items-start gap-1">
                <div class="flex flex-wrap items-center gap-2">
                  <StatusBadge
                    :status="run.outcome"
                    class="whitespace-normal!"
                  /><NeBadgeV2 v-if="run.incomplete" kind="amber" size="xs">{{
                    t("monitoring.incomplete")
                  }}</NeBadgeV2>
                </div>
                <span v-if="run.error_code" class="text-tertiary-neutral">{{
                  reason(run)
                }}</span>
              </div></NeTableCell
            >
            <NeTableCell :data-label="t('monitoringPage.duration')"
              ><span class="whitespace-nowrap">{{
                duration(run.duration_ms, lang)
              }}</span></NeTableCell
            >
            <NeTableCell :data-label="t('actions')"
              ><div class="-ml-2.5 flex gap-2 xl:ml-0 xl:justify-end">
                <NeButton
                  kind="tertiary"
                  @click="router.push('/activity/' + run.run_id)"
                  ><template #prefix
                    ><FontAwesomeIcon
                      :icon="faEye"
                      class="size-4"
                      aria-hidden="true" /></template
                  >{{ t("details")
                  }}<span class="sr-only">
                    {{ formatDateTime(run.started_at, lang) }}</span
                  ></NeButton
                >
              </div></NeTableCell
            >
          </NeTableRow>
        </NeTableBody>
        <template v-if="runsTotal !== undefined && runsTotal > 0" #paginator>
          <!-- On a phone the page buttons can be wider than the screen. -->
          <div class="max-sm:relative max-sm:overflow-x-auto">
            <NePaginator
              :current-page="page"
              :page-size="pageSize"
              :total-rows="runsTotal"
              :page-sizes="pageSizes"
              :previous-label="t('previousPage')"
              :next-label="t('nextPage')"
              :nav-pagination-label="t('pagination')"
              :page-size-label="t('pageSize')"
              :range-of-total-label="t('rangeOfTotal')"
              data-testid="calls-pagination"
              @select-page="page = $event"
              @select-page-size="pageSize = $event"
            />
          </div>
        </template>
        <template v-else-if="page > 1 || runs.data.value?.has_more" #paginator>
          <nav
            :aria-label="t('pagination')"
            data-testid="calls-pagination"
            class="border-line bg-elevation-0 text-secondary-neutral flex flex-wrap items-center justify-between gap-4 border-t px-6 py-3 text-sm"
          >
            <span>{{
              t("monitoring.range", {
                from: formatNumber((page - 1) * pageSize + 1, lang),
                to: formatNumber(
                  (page - 1) * pageSize + (runs.data.value?.items?.length || 0),
                  lang,
                ),
              })
            }}</span>
            <div class="flex gap-3">
              <NeButton
                kind="secondary"
                size="sm"
                :disabled="page === 1 || runs.isFetching.value"
                @click="page--"
                ><template #prefix
                  ><FontAwesomeIcon
                    :icon="faChevronLeft"
                    aria-hidden="true" /></template
                >{{ t("monitoring.previous") }}</NeButton
              >
              <NeButton
                kind="secondary"
                size="sm"
                :disabled="!runs.data.value?.has_more || runs.isFetching.value"
                @click="page++"
                >{{ t("monitoring.next")
                }}<template #suffix
                  ><FontAwesomeIcon
                    :icon="faChevronRight"
                    aria-hidden="true" /></template
              ></NeButton>
            </div>
          </nav>
        </template>
      </NeTable>
    </section>
    <section v-if="summary.data.value?.coverage" data-testid="daily-outcomes">
      <NeHeading tag="h5" :class="summary.data.value.utcDays ? '' : 'mb-3'">{{
        t("monitoringPage.daily")
      }}</NeHeading>
      <p
        v-if="summary.data.value.utcDays"
        class="text-muted mt-1 mb-3 max-w-2xl"
      >
        {{ t("monitoringPage.dailyUtc") }}
      </p>
      <AppEmptyState v-if="!days.length" :title="t('noResults')" />
      <NeTable
        v-else
        :aria-label="t('monitoringPage.daily')"
        card-breakpoint="xl"
      >
        <NeTableHead>
          <NeTableHeadCell class="whitespace-nowrap">{{
            t("monitoringPage.date")
          }}</NeTableHeadCell>
          <NeTableHeadCell class="whitespace-nowrap">{{
            t("monitoringPage.calls")
          }}</NeTableHeadCell>
          <NeTableHeadCell v-for="column in dayColumns" :key="column">{{
            t("monitoring.columns." + column)
          }}</NeTableHeadCell>
        </NeTableHead>
        <NeTableBody>
          <NeTableRow v-for="day in days" :key="day.day">
            <NeTableCell :data-label="t('monitoringPage.date')"
              ><span class="text-primary-neutral whitespace-nowrap">{{
                day.label
              }}</span></NeTableCell
            >
            <NeTableCell :data-label="t('monitoringPage.calls')">{{
              formatNumber(day.row.total, lang)
            }}</NeTableCell>
            <NeTableCell
              v-for="column in dayColumns"
              :key="column"
              :data-label="t('monitoring.columns.' + column)"
              >{{ formatNumber(day.row[column] || 0, lang) }}</NeTableCell
            >
          </NeTableRow>
        </NeTableBody>
      </NeTable>
    </section>
    <section id="diagnostics" class="scroll-mt-20" data-testid="diagnostics">
      <AppExpandable
        v-model="diagnosticsOpen"
        reveal
        :label="t('monitoringPage.diagnostics')"
      >
        <div class="mt-6 flex flex-col gap-12">
          <NeCard
            :title="t('monitoring.delivery')"
            :description="t('monitoringPage.deliveryDescription')"
          >
            <p v-if="!delivery.length" class="text-muted">
              {{ t("monitoringPage.healthUnavailable") }}
            </p>
            <dl
              v-else
              class="grid grid-cols-1 gap-x-8 gap-y-5 sm:grid-cols-2 xl:grid-cols-4"
            >
              <div
                v-for="item in delivery"
                :key="item.id"
                class="flex flex-col gap-1"
              >
                <dt class="text-tertiary-neutral text-sm">{{ item.label }}</dt>
                <dd class="text-primary-neutral flex items-center gap-2">
                  <StatusBadge
                    v-if="item.status"
                    :status="item.status"
                    :label="item.value"
                  /><template v-else>{{ item.value }}</template>
                </dd>
              </div>
            </dl>
          </NeCard>
          <template v-if="summary.data.value?.coverage">
            <section>
              <NeHeading tag="h5">{{ t("monitoring.performance") }}</NeHeading>
              <p class="text-muted mt-1 mb-3 max-w-2xl">
                {{ t("monitoring.percentiles") }}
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
              <section
                v-for="table in performanceTables"
                :key="table.id"
                class="min-w-0"
              >
                <NeHeading tag="h5" class="mb-3">{{ table.title }}</NeHeading>
                <AppEmptyState
                  v-if="!table.rows.length"
                  :title="t('noResults')"
                />
                <NeTable v-else :aria-label="table.title" card-breakpoint="xl">
                  <NeTableHead>
                    <NeTableHeadCell class="whitespace-nowrap">{{
                      t("name")
                    }}</NeTableHeadCell>
                    <NeTableHeadCell class="whitespace-nowrap">{{
                      table.countLabel
                    }}</NeTableHeadCell>
                    <NeTableHeadCell class="whitespace-nowrap">{{
                      t("monitoring.columns.failed")
                    }}</NeTableHeadCell>
                    <NeTableHeadCell>p50</NeTableHeadCell>
                    <NeTableHeadCell>p95</NeTableHeadCell>
                  </NeTableHead>
                  <NeTableBody>
                    <NeTableRow
                      v-for="row in pageRows(table.id, table.rows)"
                      :key="row.id"
                    >
                      <NeTableCell :data-label="t('name')"
                        ><span class="text-primary-neutral">{{
                          row.name
                        }}</span></NeTableCell
                      >
                      <NeTableCell :data-label="table.countLabel">{{
                        formatNumber(row.count, lang)
                      }}</NeTableCell>
                      <NeTableCell :data-label="t('monitoring.columns.failed')"
                        ><StatusBadge
                          v-if="row.failed"
                          status="failed"
                          :label="formatNumber(row.failed, lang)"
                        /><template v-else>0</template></NeTableCell
                      >
                      <NeTableCell data-label="p50">{{ row.p50 }}</NeTableCell>
                      <NeTableCell data-label="p95">{{ row.p95 }}</NeTableCell>
                    </NeTableRow>
                  </NeTableBody>
                  <template v-if="table.rows.length > tablePageSize" #paginator>
                    <NePaginator
                      :current-page="tablePages[table.id] || 1"
                      :total-rows="table.rows.length"
                      :page-size="tablePageSize"
                      :page-sizes="[tablePageSize]"
                      v-bind="paginatorLabels"
                      @select-page="tablePages[table.id] = $event"
                    />
                  </template>
                </NeTable>
              </section>
            </div>
          </template>
        </div>
      </AppExpandable>
    </section>
  </div>
</template>
