<script setup lang="ts">
import { ref, watch } from "vue";
import { useQuery } from "@tanstack/vue-query";
import { useI18n } from "vue-i18n";
import { NeButton, NeInlineNotification } from "@nethesis/vue-components";
import { request } from "../api";
import { formatDateTime } from "../monitoring";
import AppExpandable from "./AppExpandable.vue";

type Attempt = {
  attempt: number;
  channel: string;
  started_at: string;
  finished_at: string | null;
  outcome: string;
  error_code: string | null;
};
type Message = {
  id: string;
  revision: number;
  agent_id: string;
  kind: string;
  state: string;
  channel: string | null;
  attempts: number;
  created_at: string;
  next_at: string | null;
  error_code: string | null;
};
const { t, te, locale } = useI18n();
const expanded = ref(false);
const states = [
  "pending",
  "delivering",
  "delivered",
  "retry_scheduled",
  "uncertain",
  "failed",
];
const state = ref("");
const page = ref(1);
const selected = ref<Message>();
const changing = ref(false);
const retryError = ref(false);
const query = useQuery({
  queryKey: ["message-activity", state, page],
  queryFn: () =>
    request<{ items: Message[]; has_more: boolean }>(
      "GET",
      "/messages",
      undefined,
      {
        page: page.value,
        ...(state.value ? { state: state.value } : {}),
      },
    ),
  enabled: expanded,
  refetchInterval: 10000,
});
const attempts = useQuery({
  queryKey: ["message-attempts", selected],
  queryFn: () =>
    request<{ items: Attempt[] }>(
      "GET",
      `/messages/${selected.value?.id}/attempts`,
    ),
  enabled: () => !!selected.value,
});
watch(state, () => {
  page.value = 1;
  selected.value = undefined;
});
function label(value: string | null) {
  if (!value) return "—";
  return te(`messaging.values.${value}`)
    ? t(`messaging.values.${value}`)
    : value;
}
function date(value: string | null) {
  return value ? formatDateTime(value, String(locale.value)) : "—";
}
async function retry(row: Message) {
  changing.value = true;
  retryError.value = false;
  try {
    await request("POST", `/messages/${row.id}/retry-message`, {
      expected_revision: Number(row.revision),
    });
    await query.refetch();
  } catch {
    retryError.value = true;
  } finally {
    changing.value = false;
  }
}
</script>

<template>
  <AppExpandable v-model="expanded" :label="t('messaging.activity')" reveal>
    <div v-if="expanded" class="flex flex-col gap-4 py-4">
      <label class="flex items-center gap-3">
        {{ t("messaging.state") }}
        <select
          v-model="state"
          class="border-divider bg-elevation-0 rounded-md border px-3 py-2"
        >
          <option value="">{{ t("messaging.allStates") }}</option>
          <option v-for="value in states" :key="value" :value="value">
            {{ label(value) }}
          </option>
        </select>
      </label>
      <NeInlineNotification
        v-if="query.isError.value"
        kind="error"
        :description="t('messaging.loadError')"
      />
      <NeInlineNotification
        v-if="retryError"
        kind="error"
        :description="t('messaging.retryError')"
      />
      <p v-if="query.data.value?.items.length === 0" class="text-muted">
        {{ t("messaging.empty") }}
      </p>
      <div v-if="query.data.value?.items.length" class="overflow-x-auto">
        <table class="w-full text-left text-sm">
          <thead class="text-muted">
            <tr class="border-divider border-b">
              <th class="p-3" scope="col">{{ t("messaging.agent") }}</th>
              <th class="p-3" scope="col">{{ t("messaging.state") }}</th>
              <th class="p-3" scope="col">{{ t("messaging.channel") }}</th>
              <th class="p-3" scope="col">{{ t("messaging.attempts") }}</th>
              <th class="p-3" scope="col">{{ t("messaging.nextAttempt") }}</th>
              <th class="p-3" scope="col">{{ t("messaging.reason") }}</th>
              <th class="p-3" scope="col">{{ t("messaging.actions") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in query.data.value.items"
              :key="row.id"
              class="border-divider border-b"
            >
              <td class="p-3">
                {{ row.agent_id }}<br /><span class="text-muted">{{
                  date(row.created_at)
                }}</span>
              </td>
              <td class="p-3">{{ label(row.state) }}</td>
              <td class="p-3">{{ label(row.channel) }}</td>
              <td class="p-3">{{ row.attempts }}</td>
              <td class="p-3">{{ date(row.next_at) }}</td>
              <td class="p-3">{{ label(row.error_code) }}</td>
              <td class="p-3">
                <div class="flex flex-wrap gap-2">
                  <NeButton
                    size="sm"
                    kind="tertiary"
                    @click="
                      selected = selected?.id === row.id ? undefined : row
                    "
                    >{{ t("messaging.history") }}</NeButton
                  >
                  <NeButton
                    v-if="
                      row.state === 'failed' &&
                      !['invitation', 'instructions', 'decision'].includes(
                        row.kind,
                      )
                    "
                    size="sm"
                    :disabled="changing"
                    @click="retry(row)"
                    >{{ t("messaging.retry") }}</NeButton
                  >
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="selected" class="border-divider rounded-md border p-4">
        <p class="font-semibold">
          {{ t("messaging.history") }} · {{ selected.agent_id }} ·
          {{ date(selected.created_at) }}
        </p>
        <NeInlineNotification
          v-if="attempts.isError.value"
          kind="error"
          :description="t('messaging.loadError')"
        />
        <p v-if="attempts.data.value?.items.length === 0" class="text-muted">
          {{ t("messaging.noAttempts") }}
        </p>
        <ol v-else class="mt-2 list-decimal pl-5 text-sm">
          <li
            v-for="attempt in attempts.data.value?.items"
            :key="attempt.attempt"
          >
            {{ date(attempt.started_at) }} · {{ label(attempt.channel) }} ·
            {{ label(attempt.outcome) }}
            <template v-if="attempt.error_code">
              · {{ label(attempt.error_code) }}</template
            >
          </li>
        </ol>
      </div>
      <div v-if="page > 1 || query.data.value?.has_more" class="flex gap-2">
        <NeButton
          size="sm"
          :disabled="page === 1"
          @click="
            page--;
            selected = undefined;
          "
          >{{ t("previousPage") }}</NeButton
        >
        <NeButton
          size="sm"
          :disabled="!query.data.value?.has_more"
          @click="
            page++;
            selected = undefined;
          "
          >{{ t("nextPage") }}</NeButton
        >
      </div>
    </div>
  </AppExpandable>
</template>
