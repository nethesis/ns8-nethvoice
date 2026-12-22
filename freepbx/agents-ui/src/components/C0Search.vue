<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  NeButton,
  NeInlineNotification,
  NeTextArea,
  NeTextInput,
} from "@nethesis/vue-components";
import { useI18n } from "vue-i18n";
import { request } from "../api";
import { tool } from "../agentForm";
import type { AgentForm } from "../composables/useAgentForm";
import type { ToolDefinition } from "../types";
import FieldCombobox from "./FieldCombobox.vue";
import AppToggle from "./AppToggle.vue";

const props = defineProps<{
  form: AgentForm;
  definition: ToolDefinition;
}>();
const form = props.form;
const definition = props.definition;
const { t } = useI18n();
const binding = computed(() => tool(form.draft.value, definition.id));
type Space = { id: string; name: string };
const spaces = ref<Space[]>([]);
const spaceOptions = computed(() =>
  spaces.value.map(({ id, name }) => ({ id, label: name })),
);
const selected = ref("");
const testing = ref(false);
const result = ref<boolean>();
let generation = 0;
watch(
  [
    binding,
    () => binding.value?.enabled,
    () => binding.value?.config.url,
    form.c0Key,
  ],
  () => {
    generation++;
    spaces.value = [];
    selected.value = "";
    result.value = undefined;
    form.clearError("c0");
  },
);

function toggle(enabled: boolean) {
  const draft = form.draft.value;
  form.clearError("c0");
  if (enabled) {
    if (binding.value) {
      binding.value.enabled = true;
      return;
    }
    draft.contract_version = 10;
    draft.role = "public";
    draft.chat_model = null;
    draft.consultation ??= {
      mode: "direct",
      phone: false,
      chat: false,
      assistant_id: null,
    };
    draft.tool_bindings.push({
      tool_id: definition.id,
      tool_version: definition.version,
      enabled,
      config: { ...definition.defaults },
    });
  } else {
    form.c0Key.value = "";
    if (binding.value && form.savedC0.value) {
      binding.value.enabled = false;
      binding.value.config = { ...form.savedC0.value.config };
      return;
    }
    draft.tool_bindings = draft.tool_bindings.filter(
      (b) => b.tool_id !== definition.id,
    );
    if (tool(draft, "pbx.transfer")?.tool_version === 3)
      draft.contract_version = 9;
    else {
      draft.contract_version = 8;
      delete draft.role;
      delete draft.chat_model;
      delete draft.consultation;
    }
  }
}

function updateKey(value: string) {
  form.c0Key.value = value;
  binding.value!.config.space_id = value
    ? ""
    : form.savedC0.value?.config.space_id || "";
}

function chooseSpace(id: string) {
  if (id === selected.value || testing.value) return;
  selected.value = id;
  binding.value!.config.space_id = "";
  result.value = undefined;
  if (id) void testConnection();
}

async function testConnection() {
  const current = generation;
  const config = binding.value!.config;
  testing.value = true;
  result.value = undefined;
  try {
    const space = selected.value || config.space_id;
    const response = await request<{ ok: boolean; spaces?: Space[] }>(
      "POST",
      "/c0/test",
      {
        agent_id: form.agentId.value,
        url: config.url,
        ...(space ? { space_id: space } : {}),
        api_key: form.c0Key.value,
      },
    );
    if (current !== generation) return;
    if (response.spaces) {
      spaces.value = response.spaces;
      if (spaces.value.length > 1) return;
      selected.value = spaces.value[0].id;
    }
    result.value = response.ok;
    if (response.ok) {
      if (selected.value) config.space_id = selected.value;
      form.clearError("c0");
    }
  } catch {
    if (current === generation) result.value = false;
  } finally {
    testing.value = false;
  }
}
</script>
<template>
  <div data-field="c0" data-tool="c0" class="flex flex-col gap-6">
    <AppToggle
      :model-value="!!binding?.enabled"
      :label="definition.name"
      :tip="t('c0.help')"
      @update:model-value="toggle"
    />
    <div
      v-if="binding?.enabled"
      class="flex max-w-xl flex-col items-start gap-6"
    >
      <NeTextInput
        class="w-full"
        :label="t('c0.url')"
        :model-value="String(binding.config.url)"
        placeholder="https://c0.example.com"
        @update:model-value="
          binding.config.url = $event.trim().replace(/(\w)\/$/, '$1');
          if (form.c0Key.value) binding.config.space_id = '';
        "
      />
      <NeTextInput
        :model-value="form.c0Key.value"
        class="w-full"
        :label="t('c0.key')"
        is-password
        :show-password-label="t('showApiKey')"
        :hide-password-label="t('hideApiKey')"
        autocomplete="new-password"
        :helper-text="t('c0.keyHelp')"
        @update:model-value="updateKey"
      />
      <div v-if="spaces.length > 1" class="w-full">
        <FieldCombobox
          :label="t('c0.space')"
          :model-value="selected"
          :options="spaceOptions"
          :disabled="testing"
          :helper-text="t('c0.choose')"
          @update:model-value="chooseSpace"
        />
      </div>
      <p v-else-if="spaces.length === 1">
        {{ t("c0.selected", { name: spaces[0].name }) }}
      </p>
      <NeTextArea
        v-model="binding.instructions"
        class="w-full"
        :label="t('c0.instructions')"
        :helper-text="t('c0.instructionsHelp')"
        :placeholder="t('c0.example')"
        optional
        :optional-label="t('optional')"
        :rows="3"
        maxlength="500"
      />
      <NeButton
        kind="secondary"
        :disabled="testing"
        :loading="testing"
        @click="testConnection"
        >{{ t("c0.test") }}</NeButton
      >
      <NeInlineNotification
        v-if="result !== undefined"
        :kind="result ? 'success' : 'error'"
        :title="t(result ? 'c0.success' : 'c0.failure')"
      />
    </div>
    <p v-if="binding?.config.space_id && !spaces.length" class="break-all">
      {{ t("c0.selected", { name: binding.config.space_id }) }}
    </p>
    <p v-if="form.errors.value.c0" role="alert" class="text-sm text-red-700">
      {{ form.errors.value.c0 }}
    </p>
  </div>
</template>
