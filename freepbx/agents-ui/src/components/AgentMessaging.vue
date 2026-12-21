<script setup lang="ts">
import { ref, watch } from "vue";
import {
  NeButton,
  NeInlineNotification,
  NeTextInput,
} from "@nethesis/vue-components";
import { useI18n } from "vue-i18n";
import { request, errorCode } from "../api";
import AppToggle from "./AppToggle.vue";

const props = defineProps<{ agentId: string }>();
type Settings = {
  revision: number;
  chat_username: string;
  audio_configured: boolean;
  chat_enabled: boolean;
  chat_model: string | null;
  context_messages: number;
  context_hours: number;
  internal_enabled: boolean;
  voicemail_enabled: boolean;
  callback_enabled: boolean;
  callback_start: string;
  callback_end: string;
};
const { t, te } = useI18n();
const expanded = ref(false);
const settings = ref<Settings>();
const error = ref("");
const saving = ref(false);
const saved = ref(false);
watch([expanded, () => props.agentId], async ([open, id], _, cleanup) => {
  if (!open) return;
  let active = true;
  cleanup(() => {
    active = false;
  });
  settings.value = undefined;
  error.value = "";
  saved.value = false;
  try {
    const value = await request<Settings>("GET", `/profiles/${id}/messaging`);
    if (active) settings.value = value;
  } catch {
    if (active) error.value = t("messaging.loadError");
  }
});
async function save() {
  if (!settings.value || saving.value) return;
  const { revision, chat_username, audio_configured, ...profile } =
    settings.value;
  const id = props.agentId;
  saving.value = true;
  error.value = "";
  saved.value = false;
  try {
    const result = await request<Settings>("PUT", `/profiles/${id}/messaging`, {
      expected_revision: revision,
      profile: { ...profile, chat_model: profile.chat_model?.trim() || null },
    });
    if (id === props.agentId) {
      settings.value = result;
      saved.value = true;
    }
  } catch (failure) {
    const key = `errors.${errorCode(failure)}`;
    if (id === props.agentId)
      error.value = te(key) ? t(key) : t("messaging.saveError");
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <details
    class="border-divider mb-6 rounded-md border p-4"
    @toggle="expanded = ($event.currentTarget as HTMLDetailsElement).open"
  >
    <summary class="cursor-pointer font-medium">
      {{ t("messaging.title") }}
    </summary>
    <div v-if="expanded" class="flex max-w-xl flex-col gap-5 py-3">
      <NeInlineNotification v-if="error" kind="error" :description="error" />
      <NeInlineNotification
        v-if="saved"
        kind="success"
        :description="t('messaging.saved')"
      />
      <template v-if="settings">
        <AppToggle
          v-model="settings.chat_enabled"
          :label="t('messaging.chat')"
        />
        <p v-if="settings.chat_enabled" class="text-sm">
          {{ t("messaging.username", { user: settings.chat_username }) }}
        </p>
        <NeTextInput
          v-if="settings.chat_enabled"
          :model-value="settings.chat_model ?? ''"
          :label="t('messaging.model')"
          @update:model-value="settings.chat_model = String($event)"
        />
        <div v-if="settings.chat_enabled" class="grid gap-4 sm:grid-cols-2">
          <NeTextInput
            :model-value="String(settings.context_messages)"
            :label="t('messaging.contextMessages')"
            type="number"
            :min="1"
            :max="100"
            @update:model-value="settings.context_messages = Number($event)"
          />
          <NeTextInput
            :model-value="String(settings.context_hours)"
            :label="t('messaging.contextHours')"
            type="number"
            :min="1"
            :max="168"
            @update:model-value="settings.context_hours = Number($event)"
          />
        </div>
        <AppToggle
          v-model="settings.internal_enabled"
          :label="t('messaging.internal')"
        />
        <NeInlineNotification
          v-if="settings.internal_enabled && !settings.audio_configured"
          kind="warning"
          :description="t('messaging.audioMissing')"
        />
        <AppToggle
          v-if="settings.internal_enabled"
          v-model="settings.voicemail_enabled"
          :label="t('messaging.voicemail')"
        />
        <AppToggle
          v-if="settings.internal_enabled"
          v-model="settings.callback_enabled"
          :label="t('messaging.callback')"
        />
        <div
          v-if="settings.internal_enabled && settings.callback_enabled"
          class="grid gap-4 sm:grid-cols-2"
        >
          <NeTextInput
            v-model="settings.callback_start"
            :label="t('messaging.callbackStart')"
            type="time"
          />
          <NeTextInput
            v-model="settings.callback_end"
            :label="t('messaging.callbackEnd')"
            type="time"
          />
        </div>
        <NeButton
          class="self-start"
          :loading="saving"
          :disabled="saving"
          @click="save"
        >
          {{ t("messaging.save") }}
        </NeButton>
      </template>
    </div>
  </details>
</template>
