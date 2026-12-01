<!--
  Copyright (C) 2024 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <cv-grid fullWidth>
    <cv-row>
      <cv-column class="page-title">
        <h2>{{ $t("integrations.title") }}</h2>
      </cv-column>
    </cv-row>
    <template v-if="!isAppConfigured">
      <cv-row>
        <cv-column>
          <ResumeConfigNotification />
        </cv-column>
      </cv-row>
    </template>
    <template v-else>
      <cv-row v-if="error.getIntegrations">
        <cv-column>
          <NsInlineNotification
            kind="error"
            :title="$t('action.get-integrations')"
            :description="error.getIntegrations"
            :showCloseButton="false"
          />
        </cv-column>
      </cv-row>
      <cv-row>
        <cv-column>
          <cv-tile light>
            <cv-skeleton-text
              v-if="loading.getIntegrations"
              :paragraph="true"
              heading
              :line-count="8"
            ></cv-skeleton-text>
            <cv-form v-else @submit.prevent="requestSave">
              <h4 class="mb-4">{{ $t("integrations.chat") }}</h4>
              <NsToggle
                :label="$t('integrations.chat_toggle')"
                value="isChatEnabled"
                :disabled="loading.setIntegrations"
                v-model="isChatEnabled"
              >
                <template #tooltip>{{
                  $t("integrations.chat_tooltip")
                }}</template>
                <template slot="text-left">{{
                  $t("common.disabled")
                }}</template>
                <template slot="text-right">{{
                  $t("common.enabled")
                }}</template>
              </NsToggle>
              <!-- chat settings, only while the chat is enabled -->
              <template v-if="isChatEnabled">
                <NsTextInput
                  :label="$t('integrations.chat_retention')"
                  v-model="chatRetentionDays"
                  type="number"
                  :helper-text="$t('integrations.chat_retention_helper')"
                  :invalid-message="error.chat_retention_days"
                  :disabled="loading.setIntegrations"
                  ref="chat_retention_days"
                />
                <NsTextInput
                  :label="$t('integrations.chat_upload_quota')"
                  v-model="chatUploadQuotaMb"
                  type="number"
                  :helper-text="$t('integrations.chat_upload_quota_helper')"
                  :invalid-message="error.chat_upload_quota_mb"
                  :disabled="loading.setIntegrations"
                  ref="chat_upload_quota_mb"
                />
                <NsTextInput
                  :label="$t('integrations.chat_upload_max_file')"
                  v-model="chatUploadMaxFileMb"
                  type="number"
                  :invalid-message="error.chat_upload_max_file_mb"
                  :disabled="loading.setIntegrations"
                  ref="chat_upload_max_file_mb"
                />
              </template>
              <h4 class="mb-4 section-title">
                {{ $t("integrations.transcription_and_ai") }}
              </h4>
              <h5 class="mb-4">{{ $t("integrations.providers_section") }}</h5>
              <NsTextInput
                :label="$t('integrations.openai_api_key')"
                v-model.trim="openaiApiKey"
                :placeholder="$t('integrations.api_key_placeholder')"
                :helper-text="$t('integrations.openai_api_key_helper')"
                :disabled="loading.setIntegrations"
                :invalid-message="error.openai_api_key"
                type="password"
                :passwordHideLabel="core.$t('password.hide_password')"
                :passwordShowLabel="core.$t('password.show_password')"
                tooltipAlignment="end"
                tooltipDirection="right"
                ref="openai_api_key"
              >
                <template slot="tooltip">
                  <i18n path="integrations.openai_api_key_tooltip" tag="span">
                    <template #openaiLink>
                      <cv-link
                        href="https://platform.openai.com/api-keys"
                        target="_blank"
                        rel="noreferrer"
                      >
                        platform.openai.com
                      </cv-link>
                    </template>
                  </i18n>
                </template>
              </NsTextInput>
              <NsInlineNotification
                v-if="
                  savedOpenaiKey &&
                  !openaiApiKey &&
                  (inheritedAgents === null || inheritedAgents.length)
                "
                kind="warning"
                :title="$t('integrations.key_removal')"
                :description="
                  inheritedAgents === null
                    ? $t('integrations.inventory_unavailable')
                    : inheritedAgents.join(', ')
                "
                :showCloseButton="false"
              />
              <NsTextInput
                :label="$t('integrations.deepgram_api_key')"
                v-model.trim="deepgramApiKey"
                :placeholder="$t('integrations.api_key_placeholder')"
                :helper-text="$t('integrations.deepgram_api_key_helper')"
                :disabled="loading.setIntegrations"
                :invalid-message="error.deepgram_api_key"
                type="password"
                :passwordHideLabel="core.$t('password.hide_password')"
                :passwordShowLabel="core.$t('password.show_password')"
                tooltipAlignment="end"
                tooltipDirection="right"
                ref="deepgram_api_key"
              >
                <template slot="tooltip">
                  <i18n path="integrations.deepgram_api_key_tooltip" tag="span">
                    <template #deepgramLink>
                      <cv-link
                        href="https://deepgram.com/"
                        target="_blank"
                        rel="noreferrer"
                      >
                        deepgram.com
                      </cv-link>
                    </template>
                  </i18n>
                </template>
              </NsTextInput>
              <h5 class="mb-4 subsection-title">
                {{ $t("integrations.features_section") }}
              </h5>
              <div class="feature">
                <div class="feature-header">
                  <div>
                    <div class="feature-title">
                      {{ $t("integrations.call_transcription") }}
                    </div>
                    <p class="feature-description">
                      {{ $t("integrations.call_transcription_description") }}
                    </p>
                  </div>
                  <div class="feature-toggle">
                    <NsToggle
                      :label="$t('integrations.call_transcription')"
                      hideLabel
                      :formItem="false"
                      value="isCallTranscriptionEnabled"
                      :disabled="!hasDeepgramApiKey || loading.setIntegrations"
                      v-model="isCallTranscriptionEnabled"
                    >
                      <template slot="text-left">{{
                        $t("common.disabled")
                      }}</template>
                      <template slot="text-right">{{
                        $t("common.enabled")
                      }}</template>
                    </NsToggle>
                  </div>
                </div>
                <NsInlineNotification
                  v-if="deepgramReason"
                  kind="warning"
                  :title="deepgramReason"
                  :showCloseButton="false"
                />
                <NsInlineNotification
                  v-if="isCallTranscriptionEnabled"
                  kind="info"
                  :title="$t('integrations.call_transcription_warning_title')"
                  :description="
                    $t('integrations.call_transcription_warning_description')
                  "
                  :showCloseButton="false"
                />
              </div>
              <div class="feature">
                <div class="feature-header">
                  <div>
                    <div class="feature-title">
                      {{ $t("integrations.voicemail_transcription_enabled") }}
                    </div>
                    <p class="feature-description">
                      {{
                        $t("integrations.voicemail_transcription_description")
                      }}
                    </p>
                  </div>
                  <div class="feature-toggle">
                    <NsToggle
                      :label="
                        $t('integrations.voicemail_transcription_enabled')
                      "
                      hideLabel
                      :formItem="false"
                      value="isVoicemailTranscriptionEnabled"
                      :disabled="!hasDeepgramApiKey || loading.setIntegrations"
                      v-model="isVoicemailTranscriptionEnabled"
                    >
                      <template slot="text-left">{{
                        $t("common.disabled")
                      }}</template>
                      <template slot="text-right">{{
                        $t("common.enabled")
                      }}</template>
                    </NsToggle>
                  </div>
                </div>
                <NsInlineNotification
                  v-if="deepgramReason"
                  kind="warning"
                  :title="deepgramReason"
                  :showCloseButton="false"
                />
              </div>
              <div class="feature">
                <div class="feature-header">
                  <div>
                    <div class="feature-title">
                      {{ $t("integrations.call_summary") }}
                    </div>
                    <p class="feature-description">
                      {{ $t("integrations.call_summary_description") }}
                    </p>
                  </div>
                  <div class="feature-toggle">
                    <NsToggle
                      :label="$t('integrations.call_summary')"
                      hideLabel
                      :formItem="false"
                      value="isCallSummaryEnabled"
                      :disabled="
                        !hasOpenaiApiKey ||
                        !isCallTranscriptionEnabled ||
                        loading.setIntegrations
                      "
                      v-model="isCallSummaryEnabled"
                    >
                      <template slot="text-left">{{
                        $t("common.disabled")
                      }}</template>
                      <template slot="text-right">{{
                        $t("common.enabled")
                      }}</template>
                    </NsToggle>
                  </div>
                </div>
                <NsInlineNotification
                  v-if="callSummaryReason"
                  kind="warning"
                  :title="callSummaryReason"
                  :showCloseButton="false"
                />
              </div>
              <div class="feature">
                <div class="feature-header">
                  <div>
                    <div class="feature-title">
                      {{ $t("integrations.voice_agents") }}
                      <cv-tag
                        kind="blue"
                        size="sm"
                        :label="$t('integrations.preview')"
                      />
                    </div>
                    <p class="feature-description">
                      {{ $t("integrations.voice_agents_description") }}
                    </p>
                  </div>
                  <div class="feature-toggle">
                    <NsToggle
                      :label="$t('integrations.voice_agents')"
                      hideLabel
                      :formItem="false"
                      value="voiceAgentEnabled"
                      :disabled="loading.setIntegrations"
                      v-model="voiceAgentEnabled"
                    >
                      <template slot="text-left">{{
                        $t("common.disabled")
                      }}</template>
                      <template slot="text-right">{{
                        $t("common.enabled")
                      }}</template>
                    </NsToggle>
                  </div>
                </div>
                <template v-if="voiceAgentEnabled">
                  <NsInlineNotification
                    v-if="!hasOpenaiApiKey"
                    kind="info"
                    :title="$t('integrations.voice_agents_no_key')"
                    :showCloseButton="false"
                  />
                  <NsTextInput
                    v-if="voiceAgentLiveLimit !== null"
                    class="feature-limit"
                    :label="$t('integrations.voice_agent_live_limit')"
                    v-model="voiceAgentLiveLimit"
                    type="number"
                    :helper-text="
                      $t('integrations.voice_agent_live_limit_help')
                    "
                    :invalid-message="error.voice_agent_live_ws_max_calls"
                    :disabled="loading.setIntegrations"
                    ref="voice_agent_live_ws_max_calls"
                  />
                  <cv-link
                    v-if="savedVoiceAgentEnabled && agentsUrl"
                    :href="agentsUrl"
                    target="_blank"
                    rel="noreferrer"
                  >
                    {{ $t("integrations.open_voice_agents") }}
                  </cv-link>
                </template>
                <NsInlineNotification
                  v-if="applyStatus !== 'applied'"
                  :kind="applyStatus === 'failed' ? 'error' : 'info'"
                  :title="$t('integrations.apply_' + applyStatus)"
                  :description="applyErrorDescription"
                  :showCloseButton="false"
                />
                <NsButton
                  v-if="applyStatus === 'pending'"
                  kind="ghost"
                  type="button"
                  :loading="loading.refreshApplyStatus"
                  :disabled="
                    loading.refreshApplyStatus || loading.setIntegrations
                  "
                  @click="getIntegrations(true)"
                >
                  {{ $t("integrations.refresh_apply_status") }}
                </NsButton>
              </div>
              <NsInlineNotification
                v-if="error.setIntegrations"
                kind="error"
                :title="$t('action.set-integrations')"
                :description="error.setIntegrations"
                :showCloseButton="false"
              />
              <NsButton
                kind="primary"
                :icon="Save20"
                :loading="loading.setIntegrations"
                :disabled="loading.setIntegrations"
              >
                {{ $t("common.save") }}
              </NsButton>
            </cv-form>
          </cv-tile>
        </cv-column>
      </cv-row>
    </template>
    <NsModal
      v-if="core && isAppConfigured"
      :visible="showDisablePreviewModal"
      :close-aria-label="$t('status.close')"
      @modal-hidden="showDisablePreviewModal = false"
      @primary-click="confirmDisablePreview"
    >
      <template slot="title">{{
        $t("integrations.disable_voice_agent_preview")
      }}</template>
      <template slot="content">
        <p>{{ $t("integrations.disable_voice_agent_preview_description") }}</p>
        <p v-if="voiceAgentPreviewImpact === null">
          {{ $t("integrations.inventory_unavailable") }}
        </p>
        <ul
          v-else-if="voiceAgentPreviewImpact.length"
          class="bx--list--unordered"
        >
          <li
            v-for="agent in voiceAgentPreviewImpact"
            :key="agent.agent_id"
            class="bx--list__item"
          >
            {{
              $t("integrations.voice_agent_preview_route", {
                name: agent.name,
                destination: previewFallbackLabel(
                  agent.fallback_destination_id
                ),
              })
            }}
          </li>
        </ul>
      </template>
      <template slot="secondary-button">{{
        core.$t("common.cancel")
      }}</template>
      <template slot="primary-button">{{
        $t("integrations.disable_voice_agent_preview_button")
      }}</template>
    </NsModal>
  </cv-grid>
</template>

<script>
import to from "await-to-js";
import { mapState } from "vuex";
import {
  QueryParamService,
  UtilService,
  TaskService,
  IconService,
  PageTitleService,
} from "@nethserver/ns8-ui-lib";
import ResumeConfigNotification from "@/components/first-configuration/ResumeConfigNotification.vue";

export default {
  name: "Integrations",
  components: { ResumeConfigNotification },
  mixins: [
    TaskService,
    IconService,
    UtilService,
    QueryParamService,
    PageTitleService,
  ],
  pageTitle() {
    return this.$t("integrations.title") + " - " + this.appName;
  },
  data() {
    return {
      q: {
        page: "integrations",
      },
      urlCheckInterval: null,
      deepgramApiKey: "",
      openaiApiKey: "",
      savedOpenaiKey: false,
      voiceAgentEnabled: false,
      voiceAgentLiveLimit: null,
      savedVoiceAgentEnabled: false,
      voiceAgentPreviewImpact: null,
      showDisablePreviewModal: false,
      applyStatus: "applied",
      applyError: null,
      inheritedAgents: [],
      isCallTranscriptionEnabled: false,
      isVoicemailTranscriptionEnabled: false,
      isCallSummaryEnabled: false,
      isChatEnabled: false,
      chatRetentionDays: "365",
      chatUploadQuotaMb: "200",
      chatUploadMaxFileMb: "25",
      loading: {
        getIntegrations: false,
        refreshApplyStatus: false,
        setIntegrations: false,
      },
      error: {
        getIntegrations: "",
        setIntegrations: "",
        deepgram_api_key: "",
        openai_api_key: "",
        voice_agent_live_ws_max_calls: "",
        chat_retention_days: "",
        chat_upload_quota_mb: "",
        chat_upload_max_file_mb: "",
      },
    };
  },
  computed: {
    ...mapState([
      "configuration",
      "instanceName",
      "core",
      "appName",
      "isAppConfigured",
      "isShownFirstConfigurationModal",
    ]),
    hasDeepgramApiKey() {
      return !!this.deepgramApiKey;
    },
    hasOpenaiApiKey() {
      return !!this.openaiApiKey;
    },
    deepgramReason() {
      return this.hasDeepgramApiKey
        ? ""
        : this.$t("integrations.requires_deepgram");
    },
    callSummaryReason() {
      if (!this.hasOpenaiApiKey && !this.isCallTranscriptionEnabled) {
        return this.$t("integrations.requires_openai_and_call_transcription");
      }
      if (!this.hasOpenaiApiKey) {
        return this.$t("integrations.requires_openai");
      }
      return this.isCallTranscriptionEnabled
        ? ""
        : this.$t("integrations.requires_call_transcription");
    },
    agentsUrl() {
      const host = this.configuration && this.configuration.nethvoice_host;
      return host ? `https://${host}/freepbx/agents-ui/` : "";
    },
    applyErrorDescription() {
      if (this.applyStatus !== "failed") {
        return "";
      }
      const key = "integrations.apply_error_" + this.applyError;
      return this.$te(key)
        ? this.$t(key)
        : this.$t("integrations.apply_error_apply_failed");
    },
  },
  beforeRouteEnter(to, from, next) {
    next((vm) => {
      vm.watchQueryData(vm);
      vm.urlCheckInterval = vm.initUrlBindingForApp(vm, vm.q.page);
    });
  },
  beforeRouteLeave(to, from, next) {
    clearInterval(this.urlCheckInterval);
    next();
  },
  created() {
    this.getIntegrations();
  },
  methods: {
    async getIntegrations(statusOnly = false) {
      const loadingField = statusOnly
        ? "refreshApplyStatus"
        : "getIntegrations";
      this.loading[loadingField] = true;
      this.error.getIntegrations = "";
      const taskAction = "get-integrations";
      const eventId = this.getUuid();

      // register to task error
      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        (result, context) =>
          this.getIntegrationsAborted(result, context, loadingField)
      );

      // register to task completion
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        (context, result) =>
          this.getIntegrationsCompleted(context, result, loadingField)
      );

      const res = await to(
        this.createModuleTaskForApp(this.instanceName, {
          action: taskAction,
          extra: {
            title: this.$t("action." + taskAction),
            isNotificationHidden: true,
            eventId,
          },
        })
      );
      const err = res[0];

      if (err) {
        console.error(`error creating task ${taskAction}`, err);
        this.error.getIntegrations = this.getErrorMessage(err);
        this.loading[loadingField] = false;
        return;
      }
    },
    getIntegrationsAborted(taskResult, taskContext, loadingField) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.getIntegrations = this.$t("error.generic_error");
      this.loading[loadingField] = false;
    },
    getIntegrationsCompleted(taskContext, taskResult, loadingField) {
      const integrations = taskResult.output;
      this.loading[loadingField] = false;
      this.applyStatus = integrations.satellite_apply_status || "applied";
      this.applyError = integrations.satellite_apply_error || null;
      this.voiceAgentPreviewImpact = Array.isArray(
        integrations.voice_agent_preview_impact
      )
        ? integrations.voice_agent_preview_impact
        : null;
      if (loadingField === "refreshApplyStatus") {
        return;
      }
      this.deepgramApiKey = integrations.deepgram_api_key || "";
      this.openaiApiKey = integrations.openai_api_key || "";
      this.isCallTranscriptionEnabled =
        integrations.satellite_call_transcription_enabled || false;
      this.isVoicemailTranscriptionEnabled =
        integrations.satellite_voicemail_transcription_enabled || false;
      this.isCallSummaryEnabled =
        integrations.satellite_call_summary_enabled || false;
      this.savedOpenaiKey = !!integrations.openai_api_key;
      this.voiceAgentEnabled = !!integrations.voice_agent_enabled;
      this.voiceAgentLiveLimit = Number.isInteger(
        integrations.voice_agent_live_ws_max_calls
      )
        ? String(integrations.voice_agent_live_ws_max_calls)
        : null;
      this.savedVoiceAgentEnabled = this.voiceAgentEnabled;
      this.inheritedAgents =
        integrations.inherited_agents === undefined
          ? []
          : integrations.inherited_agents;
      this.isChatEnabled = integrations.chat_enabled || false;
      this.chatRetentionDays = String(integrations.chat_retention_days || 365);
      this.chatUploadQuotaMb = String(integrations.chat_upload_quota_mb || 200);
      this.chatUploadMaxFileMb = String(
        integrations.chat_upload_max_file_mb || 25
      );
    },
    validateChat() {
      this.error.chat_retention_days = "";
      this.error.chat_upload_quota_mb = "";
      this.error.chat_upload_max_file_mb = "";
      if (!this.isChatEnabled) {
        return true;
      }
      const days = Number(this.chatRetentionDays);
      const quota = Number(this.chatUploadQuotaMb);
      const maxFile = Number(this.chatUploadMaxFileMb);
      if (!Number.isInteger(days) || days < 1 || days > 3650) {
        this.error.chat_retention_days = this.$t(
          "integrations.chat_retention_invalid"
        );
      } else if (!Number.isInteger(quota) || quota < 10 || quota > 100000) {
        this.error.chat_upload_quota_mb = this.$t(
          "integrations.chat_upload_quota_invalid"
        );
      } else if (!Number.isInteger(maxFile) || maxFile < 1 || maxFile > 1024) {
        this.error.chat_upload_max_file_mb = this.$t(
          "integrations.chat_upload_max_file_invalid"
        );
      } else if (maxFile > quota) {
        this.error.chat_upload_max_file_mb = this.$t(
          "integrations.chat_upload_max_file_over_quota"
        );
      }
      for (const field of [
        "chat_retention_days",
        "chat_upload_quota_mb",
        "chat_upload_max_file_mb",
      ]) {
        if (this.error[field]) {
          this.focusElement(field);
          return false;
        }
      }
      return true;
    },
    previewFallbackLabel(destination) {
      if (destination === "hangup") {
        return this.$t("integrations.voice_agent_preview_hangup");
      }
      if (destination.startsWith("extension:")) {
        return this.$t("integrations.voice_agent_preview_extension", {
          number: destination.slice("extension:".length),
        });
      }
      return destination.replace(/^native:/, "");
    },
    requestSave() {
      if (this.loading.setIntegrations || !this.validateChat()) {
        return;
      }
      this.error.voice_agent_live_ws_max_calls = "";
      const limit = Number(this.voiceAgentLiveLimit);
      if (
        this.voiceAgentEnabled &&
        this.voiceAgentLiveLimit !== null &&
        (String(this.voiceAgentLiveLimit).trim() === "" ||
          !Number.isInteger(limit) ||
          limit < 0 ||
          limit > 32)
      ) {
        this.error.voice_agent_live_ws_max_calls = this.$t(
          "integrations.voice_agent_live_limit_invalid"
        );
        this.focusElement("voice_agent_live_ws_max_calls");
        return;
      }
      if (this.savedVoiceAgentEnabled && !this.voiceAgentEnabled) {
        this.showDisablePreviewModal = true;
        return;
      }
      this.setIntegrations();
    },
    confirmDisablePreview() {
      if (this.showDisablePreviewModal) {
        this.showDisablePreviewModal = false;
        this.setIntegrations();
      }
    },
    async setIntegrations() {
      const hasDeepgramApiKey = this.hasDeepgramApiKey;
      const hasOpenaiApiKey =
        this.hasOpenaiApiKey && this.isCallTranscriptionEnabled;
      this.error.setIntegrations = "";
      this.error.deepgram_api_key = "";
      this.error.openai_api_key = "";
      this.loading.setIntegrations = true;
      const taskAction = "set-integrations";
      const eventId = this.getUuid();

      // register to task error
      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.setIntegrationsAborted
      );

      // register to task validation
      this.core.$root.$once(
        `${taskAction}-validation-failed-${eventId}`,
        this.setIntegrationsValidationFailed
      );

      // register to task completion
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.setIntegrationsCompleted
      );

      const res = await to(
        this.createModuleTaskForApp(this.instanceName, {
          action: taskAction,
          data: {
            voice_agent_enabled: this.voiceAgentEnabled,
            ...(this.voiceAgentEnabled &&
              this.voiceAgentLiveLimit !== null && {
                voice_agent_live_ws_max_calls: Number(this.voiceAgentLiveLimit),
              }),
            chat_enabled: this.isChatEnabled,
            ...(this.isChatEnabled && {
              chat_retention_days: Number(this.chatRetentionDays),
              chat_upload_quota_mb: Number(this.chatUploadQuotaMb),
              chat_upload_max_file_mb: Number(this.chatUploadMaxFileMb),
            }),
            deepgram_api_key: this.deepgramApiKey,
            openai_api_key: this.openaiApiKey,
            satellite_call_transcription_enabled: hasDeepgramApiKey
              ? this.isCallTranscriptionEnabled
              : false,
            satellite_voicemail_transcription_enabled: hasDeepgramApiKey
              ? this.isVoicemailTranscriptionEnabled
              : false,
            satellite_call_summary_enabled: hasOpenaiApiKey
              ? this.isCallSummaryEnabled
              : false,
          },
          extra: {
            title: this.$t("action." + taskAction),
            description: this.$t("common.processing"),
            eventId,
          },
        })
      );
      const err = res[0];

      if (err) {
        console.error(`error creating task ${taskAction}`, err);
        this.error.setIntegrations = this.getErrorMessage(err);
        this.loading.setIntegrations = false;
        return;
      }
    },
    setIntegrationsAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.setIntegrations = this.$t("error.generic_error");
      this.loading.setIntegrations = false;
    },
    setIntegrationsValidationFailed(validationErrors) {
      this.loading.setIntegrations = false;

      for (const validationError of validationErrors) {
        const param = validationError.parameter;

        // set i18n error message
        this.error[param] = this.$t("settings." + validationError.error);
      }
    },
    setIntegrationsCompleted() {
      this.getIntegrations();
      this.loading.setIntegrations = false;
    },
  },
  watch: {
    deepgramApiKey(value) {
      if (value) {
        return;
      }
      this.isCallTranscriptionEnabled = false;
      this.isVoicemailTranscriptionEnabled = false;
      this.isCallSummaryEnabled = false;
    },
    openaiApiKey(value) {
      if (value) {
        return;
      }
      this.isCallSummaryEnabled = false;
    },
    isCallTranscriptionEnabled(value) {
      if (value) {
        return;
      }
      this.isCallSummaryEnabled = false;
    },
  },
};
</script>

<style scoped lang="scss">
@import "../styles/carbon-utils";

// a line and some room between the chat and the transcription sections
.section-title {
  margin-top: $spacing-07;
  padding-top: $spacing-07;
  border-top: 1px solid $ui-03;
}

.subsection-title {
  margin-top: $spacing-07;
}

// one bordered block per feature, with its switch on the right
.feature {
  border: 1px solid $ui-03;
  padding: $spacing-05;
  margin-bottom: $spacing-05;
  max-width: 48rem;
}

.feature-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: $spacing-05;
}

.feature-title {
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: $spacing-03;
}

.feature-description {
  margin-top: $spacing-02;
  color: $text-02;
}

.feature-toggle {
  flex: 0 0 auto;
  min-width: 8rem;
}

.feature .bx--inline-notification {
  max-width: none;
  margin-bottom: 0;
}

.feature-limit {
  margin-top: $spacing-05;
}
</style>
