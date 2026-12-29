<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  NeButton,
  NeCheckbox,
  NeInlineNotification,
  NeSideDrawer,
  NeTabs,
  NeTextInput,
} from "@nethesis/vue-components";
import { useI18n } from "vue-i18n";
import { MAX_EXTENSIONS } from "../agentForm";
import {
  MAX_ROUTING_DESCRIPTIONS,
  routingDescriptions,
  type Destination,
  type DestinationSelection,
} from "../composables/useDestinations";
const props = defineProps<{
  isShown: boolean;
  selection: DestinationSelection;
  extensions: Destination[];
  queues: Destination[];
}>();
const emit = defineEmits<{ close: []; save: [value: DestinationSelection] }>();
const { t } = useI18n();
const draft = ref<DestinationSelection>({ extensions: {}, queues: {} });
const tab = ref<"extensions" | "queues">("queues");
const search = ref("");
watch(
  () => props.isShown,
  (shown) => {
    if (!shown) return;
    draft.value = JSON.parse(JSON.stringify(props.selection));
    tab.value = "queues";
    search.value = "";
  },
  { immediate: true },
);
const list = computed(() =>
  tab.value === "queues" ? props.queues : props.extensions,
);
const map = computed(() => draft.value[tab.value]);
const count = computed(() => Object.keys(map.value).length);
const visible = computed(() => {
  const query = search.value.trim().toLocaleLowerCase();
  return list.value.filter(
    (item) =>
      !query ||
      item.name.toLocaleLowerCase().includes(query) ||
      item.number.includes(query),
  );
});
const tabs = computed(() => [
  {
    name: "queues",
    label: t("destinations.queuesTab", {
      count: Object.keys(draft.value.queues).length,
    }),
  },
  {
    name: "extensions",
    label: t("destinations.extensionsTab", {
      count: Object.keys(draft.value.extensions).length,
    }),
  },
]);
const tooManyExtensions = computed(
  () => Object.keys(draft.value.extensions).length > MAX_EXTENSIONS,
);
const descriptionCount = computed(
  () => routingDescriptions(draft.value).length,
);
const tooManyDescriptions = computed(
  () => descriptionCount.value > MAX_ROUTING_DESCRIPTIONS,
);
function toggle(id: string, on: boolean) {
  if (on) {
    if (!(id in map.value)) map.value[id] = "";
  } else delete map.value[id];
}
function setAll(on: boolean) {
  for (const item of list.value) toggle(item.id, on);
}
function selectTab(value: string) {
  tab.value = value === "queues" ? "queues" : "extensions";
  search.value = "";
}
</script>
<template>
  <NeSideDrawer
    :is-shown="isShown"
    :title="t('destinations.manage')"
    :close-aria-label="t('closeDrawer')"
    @close="emit('close')"
  >
    <div class="flex flex-col gap-6">
      <p class="text-muted">{{ t("destinations.help") }}</p>
      <p class="text-muted -mt-2" aria-live="polite">
        {{
          t("destinations.descriptionCount", {
            count: descriptionCount,
            max: MAX_ROUTING_DESCRIPTIONS,
          })
        }}
      </p>
      <NeTabs
        :tabs="tabs"
        :selected="tab"
        :sr-select-tab-label="t('destinations.selectTab')"
        :sr-tabs-label="t('destinations.types')"
        @select-tab="selectTab"
      />
      <NeTextInput
        v-model="search"
        is-search
        :placeholder="
          t(
            tab === 'queues'
              ? 'destinations.filterQueues'
              : 'destinations.filterExtensions',
          )
        "
        :clear-search-label="t('clear')"
      />
      <div class="-mt-2 flex items-center gap-2">
        <span class="text-muted">{{
          t("destinations.selectedCount", { count, total: list.length })
        }}</span>
        <NeButton
          v-if="list.length && count === list.length"
          kind="tertiary"
          size="sm"
          @click="setAll(false)"
          >{{ t("clearSelection") }}</NeButton
        >
        <NeButton
          v-else-if="list.length"
          kind="tertiary"
          size="sm"
          @click="setAll(true)"
          >{{ t("selectAll") }}</NeButton
        >
      </div>
      <NeInlineNotification
        v-if="tooManyExtensions"
        kind="error"
        :title="t('destinations.tooMany', { max: MAX_EXTENSIONS })"
      />
      <p v-if="!visible.length" class="text-muted py-6 text-center">
        {{ t("noOptions") }}
      </p>
      <ul v-else class="divide-divider -mt-2 divide-y">
        <li
          v-for="item in visible"
          :key="item.id"
          class="flex flex-col gap-3 py-4"
        >
          <NeCheckbox
            :id="'dest-' + item.id"
            :model-value="item.id in map"
            :label="item.name"
            @update:model-value="toggle(item.id, $event)"
            ><template #description>{{
              t(
                tab === "queues"
                  ? "destinations.queueNumber"
                  : "destinations.extensionNumber",
                { number: item.number },
              )
            }}</template></NeCheckbox
          >
          <div v-if="item.id in map" class="ml-7">
            <NeTextInput
              v-model="map[item.id]"
              :label="t('destinations.routingDescription')"
              optional
              :optional-label="t('optional')"
              :placeholder="t('destinations.routingPlaceholder')"
              maxlength="500"
            />
          </div>
        </li>
      </ul>
      <NeInlineNotification
        v-if="tooManyDescriptions"
        kind="error"
        :title="
          t('destinations.tooManyDescriptions', {
            max: MAX_ROUTING_DESCRIPTIONS,
          })
        "
      />
      <div class="border-divider flex justify-end gap-4 border-t pt-6">
        <NeButton kind="tertiary" @click="emit('close')">{{
          t("cancel")
        }}</NeButton>
        <NeButton
          kind="primary"
          :disabled="tooManyExtensions || tooManyDescriptions"
          @click="emit('save', draft)"
          >{{ t("saveAction") }}</NeButton
        >
      </div>
    </div>
  </NeSideDrawer>
</template>
