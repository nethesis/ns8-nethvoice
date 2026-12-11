<!--
  Copyright (C) 2025 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <NsWizard
    size="default"
    class="first-configuration-wizard"
    :visible="isShown"
    :cancelLabel="core.$t('common.cancel')"
    :previousLabel="$t('common.previous')"
    :nextLabel="nextButtonLabel || $t('common.next')"
    :isPreviousDisabled="!isPreviousEnabled"
    :isNextDisabled="isNextButtonDisabled"
    :isNextLoading="isNextLoading"
    :isCancelDisabled="isConfiguringNethvoice"
    :autoHideOff="isConfiguringNethvoice"
    @modal-hidden="$emit('hide')"
    @cancel="$emit('hide')"
    @previousStep="previousStep"
    @nextStep="next"
  >
    <template slot="title">{{ $t("welcome.configure_nethvoice") }}</template>
    <template slot="content">
      <NsInlineNotification
        v-if="error.getDefaults"
        kind="error"
        :title="$t('action.get-defaults')"
        :description="error.getDefaults"
        :showCloseButton="false"
      />
      <NsInlineNotification
        v-if="error.getStatus"
        kind="error"
        :title="$t('action.get-status')"
        :description="error.getStatus"
        :showCloseButton="false"
      />
      <cv-skeleton-text
        v-if="isLoadingProxyStatus"
        :paragraph="true"
        heading
        :line-count="7"
        class="progress"
      ></cv-skeleton-text>
      <div v-show="!isLoadingProxyStatus">
        <NsProgress :stepId="step" :steps="progressSteps" class="progress" />
        <AccountProviderStep
          v-if="step == ACCOUNT_PROVIDER_STEP"
          :nodeLabel="nodeLabel"
          :accountProvider="accountProvider"
          @set-step="step = $event"
          @set-account-provider="accountProvider = $event"
          @set-previous-enabled="isPreviousEnabled = $event"
          @set-next-enabled="isNextEnabled = $event"
          @set-next-loading="isNextLoading = $event"
          @set-next-label="nextButtonLabel = $event"
          @change-account-provider-type="accountProviderType = $event"
          ref="accountProviderStep"
        />
        <OpenldapStep
          v-if="step == OPENLDAP_STEP"
          @set-step="step = $event"
          @set-account-provider="accountProvider = $event"
          @set-previous-enabled="isPreviousEnabled = $event"
          @set-next-enabled="isNextEnabled = $event"
          @set-next-loading="isNextLoading = $event"
          @set-next-label="nextButtonLabel = $event"
          ref="openldapStep"
        />
        <ProxyStep
          v-if="step == PROXY_STEP"
          :isProxyInstalled="isProxyInstalled"
          :proxyModuleId="proxyModuleId"
          :loadingNethvoiceDefaults="loading.getDefaults"
          :nodeLabel="nodeLabel"
          @set-proxy-module-id="proxyModuleId = $event"
          @set-proxy-installed="isProxyInstalled = $event"
          @set-step="step = $event"
          @set-previous-enabled="isPreviousEnabled = $event"
          @set-next-enabled="isNextEnabled = $event"
          @set-next-loading="isNextLoading = $event"
          @set-next-label="nextButtonLabel = $event"
          ref="proxyStep"
        />
        <AdminUserStep
          v-if="step == ADMIN_USER_STEP"
          :accountProvider="accountProvider"
          :adminUser="adminUser"
          :adminUserError="adminUserError"
          @set-admin-user="adminUser = $event"
          @set-step="step = $event"
          @set-previous-enabled="isPreviousEnabled = $event"
          @set-next-enabled="isNextEnabled = $event"
          @set-next-loading="isNextLoading = $event"
          @set-next-label="nextButtonLabel = $event"
          ref="adminUserStep"
        />
        <!-- kept alive: what was typed survives a trip back to the
             administrator step, e.g. when configure-module refuses it;
             a new key at every opening discards it -->
        <keep-alive :key="wizardRun">
          <NethvoiceStep
            v-if="step == NETHVOICE_STEP"
            :accountProvider="accountProvider"
            :adminUser="adminUser"
            :isProxyAlreadyConfigured="isProxyAlreadyConfigured"
            ref="nethvoiceStep"
            @admin-user-invalid="onAdminUserInvalid"
            @set-previous-enabled="isPreviousEnabled = $event"
            @set-next-enabled="isNextEnabled = $event"
            @set-next-loading="isNextLoading = $event"
            @set-next-label="nextButtonLabel = $event"
            @finish="$emit('configured')"
          />
        </keep-alive>
      </div>
    </template>
  </NsWizard>
</template>

<script>
import { UtilService, TaskService, IconService } from "@nethserver/ns8-ui-lib";
import to from "await-to-js";
import { mapState, mapActions } from "vuex";
import AccountProviderStep from "./AccountProviderStep.vue";
import OpenldapStep from "./OpenldapStep.vue";
import ProxyStep from "./ProxyStep.vue";
import AdminUserStep from "./AdminUserStep.vue";
import NethvoiceStep from "./NethvoiceStep.vue";

// steps:
export const ACCOUNT_PROVIDER_STEP = "accountProvider";
export const OPENLDAP_STEP = "openldap";
export const PROXY_STEP = "proxy";
export const ADMIN_USER_STEP = "adminUser";
export const NETHVOICE_STEP = "nethvoice";

export default {
  components: {
    AccountProviderStep,
    OpenldapStep,
    ProxyStep,
    AdminUserStep,
    NethvoiceStep,
  },
  name: "FirstConfigurationModal",
  mixins: [UtilService, TaskService, IconService],
  props: {
    isShown: {
      type: Boolean,
      default: true,
    },
  },
  data() {
    return {
      step: "",
      accountProvider: null,
      // optional NethVoice administrator, sent by the NethVoice step
      adminUser: "",
      // configure-module refused adminUser
      adminUserError: "",
      // incremented at every opening of the wizard
      wizardRun: 0,
      proxyModuleId: "",
      isProxyInstalled: false,
      isProxyAlreadyConfigured: false,
      installingProxyProgress: 0,
      configuringProxyProgress: 0,
      isPreviousEnabled: false,
      isNextEnabled: false,
      isNextLoading: false,
      nextButtonLabel: "",
      accountProviderType: "",
      // Expose constants for template use
      ACCOUNT_PROVIDER_STEP,
      OPENLDAP_STEP,
      PROXY_STEP,
      ADMIN_USER_STEP,
      NETHVOICE_STEP,
      loading: {
        getDefaults: false,
        getStatus: false,
        getProxyConfig: false,
      },
      error: {
        getDefaults: "",
        getStatus: "",
      },
    };
  },
  computed: {
    ...mapState(["core", "instanceName", "instanceStatus"]),
    isLoadingProxyStatus() {
      return this.loading.getDefaults || this.loading.getProxyConfig;
    },
    // configure-module is running: closing the wizard would let "Resume
    // configuration" open a new one, start the task again and lose the end of
    // this one. Cancel is disabled, close and Esc do nothing (autoHideOff)
    isConfiguringNethvoice() {
      return this.step == NETHVOICE_STEP && this.isNextLoading;
    },
    // also checked by next(): Enter submits the wizard with Next disabled
    isNextButtonDisabled() {
      return !this.isNextEnabled || this.isLoadingProxyStatus;
    },
    nodeLabel() {
      if (this.instanceStatus && this.instanceStatus.node_ui_name) {
        return this.instanceStatus.node_ui_name;
      } else if (this.instanceStatus) {
        return `${this.$t("common.node_id", { id: this.instanceStatus.node })}`;
      } else {
        return "";
      }
    },
    progressSteps() {
      const accountProviderProgressStep = {
        id: ACCOUNT_PROVIDER_STEP,
        label: this.$t("welcome.account_provider"),
      };

      const openldapProgressStep = {
        id: OPENLDAP_STEP,
        label: this.$t("welcome.openldap"),
      };

      const proxyProgressStep = {
        id: PROXY_STEP,
        label: "NethVoice Proxy",
      };

      const adminUserProgressStep = {
        id: ADMIN_USER_STEP,
        label: this.$t("welcome.nethvoice_administrator"),
      };

      const nethvoiceProgressStep = {
        id: NETHVOICE_STEP,
        label: this.$t("welcome.nethvoice_application"),
      };

      const steps = [accountProviderProgressStep];

      if (this.accountProviderType === "create_openldap") {
        steps.push(openldapProgressStep);
      }

      if (!this.isProxyAlreadyConfigured) {
        steps.push(proxyProgressStep);
      }
      steps.push(adminUserProgressStep);
      steps.push(nethvoiceProgressStep);
      return steps;
    },
  },
  watch: {
    step: "skipProxyStepIfConfigured",
    isProxyAlreadyConfigured: "skipProxyStepIfConfigured",
    // the administrator is a user of the chosen domain
    "accountProvider.domain"() {
      this.adminUser = "";
    },
    adminUser() {
      this.adminUserError = "";
    },
    isShown: function () {
      if (this.isShown) {
        this.isProxyAlreadyConfigured = false;
        this.adminUserError = "";
        this.wizardRun++;
        this.getDefaults();

        if (!this.instanceStatus) {
          // retrieve installation node, needed for openldap and proxy installation
          this.getStatus();
        }

        // show first step
        this.step = ACCOUNT_PROVIDER_STEP;
      }
    },
  },
  methods: {
    ...mapActions(["setInstanceStatusInStore", "setDefaultsInStore"]),
    skipProxyStepIfConfigured() {
      if (this.step == PROXY_STEP && this.isProxyAlreadyConfigured) {
        this.step = ADMIN_USER_STEP;
      }
    },
    onAdminUserInvalid(message) {
      // show the error on the field of the administrator step
      this.step = ADMIN_USER_STEP;
      this.$nextTick(() => {
        this.adminUserError = message;
      });
    },
    previousStep() {
      switch (this.step) {
        case OPENLDAP_STEP:
        case PROXY_STEP:
          this.step = ACCOUNT_PROVIDER_STEP;
          break;
        case ADMIN_USER_STEP:
          this.step = this.isProxyAlreadyConfigured
            ? ACCOUNT_PROVIDER_STEP
            : PROXY_STEP;
          break;
        case NETHVOICE_STEP:
          this.step = ADMIN_USER_STEP;
          break;
      }
    },
    next() {
      if (this.isNextButtonDisabled) {
        return;
      }

      switch (this.step) {
        case ACCOUNT_PROVIDER_STEP:
          this.$refs.accountProviderStep.next();
          break;
        case OPENLDAP_STEP:
          this.$refs.openldapStep.next();
          break;
        case PROXY_STEP:
          this.$refs.proxyStep.next();
          break;
        case ADMIN_USER_STEP:
          this.$refs.adminUserStep.next();
          break;
        case NETHVOICE_STEP:
          this.$refs.nethvoiceStep.next();
          break;
      }
    },
    async getStatus() {
      this.loading.getStatus = true;
      this.error.getStatus = "";
      const taskAction = "get-status";
      const eventId = this.getUuid();

      // register to task error
      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.getStatusAborted
      );

      // register to task completion
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.getStatusCompleted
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
        this.error.getStatus = this.getErrorMessage(err);
        this.loading.getStatus = false;
        return;
      }
    },
    getStatusAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.getStatus = this.$t("error.generic_error");
      this.loading.getStatus = false;
    },
    getStatusCompleted(taskContext, taskResult) {
      this.status = taskResult.output;

      // save status to vuex store
      this.setInstanceStatusInStore(this.status);
      this.loading.getStatus = false;
    },
    async getDefaults() {
      this.loading.getDefaults = true;
      const taskAction = "get-defaults";
      const eventId = this.getUuid();

      // register to task error
      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.getDefaultsAborted
      );

      // register to task completion
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.getDefaultsCompleted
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
        this.error.getDefaults = this.getErrorMessage(err);
        this.loading.getDefaults = false;
        return;
      }
    },
    getDefaultsAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.getDefaults = this.$t("error.generic_error");
      this.loading.getDefaults = false;
    },
    getDefaultsCompleted(taskContext, taskResult) {
      const defaults = taskResult.output;

      // save defaults to vuex store
      this.setDefaultsInStore(defaults);

      this.isProxyInstalled = defaults.proxy_status.proxy_installed;

      if (this.isProxyInstalled) {
        this.proxyModuleId = defaults.proxy_status.module_id;
        this.getProxyConfig();
      }

      this.timezoneList = [];
      defaults.accepted_timezone_list.forEach((value) =>
        this.timezoneList.push({
          name: value,
          label: value,
          value: value,
        })
      );
      this.loading.getDefaults = false;
    },
    async getProxyConfig() {
      this.loading.getProxyConfig = true;
      const taskAction = "get-configuration";
      const eventId = this.getUuid();

      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.getProxyConfigAborted
      );

      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.getProxyConfigCompleted
      );

      const res = await to(
        this.createModuleTaskForApp(this.proxyModuleId, {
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
        this.loading.getProxyConfig = false;
      }
    },
    getProxyConfigAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.loading.getProxyConfig = false;
    },
    getProxyConfigCompleted(taskContext, taskResult) {
      const proxyConfig = taskResult.output;
      this.isProxyAlreadyConfigured = !!(
        proxyConfig.fqdn && !proxyConfig.fqdn.endsWith(".invalid")
      );
      this.loading.getProxyConfig = false;
    },
  },
};
</script>

<style scoped lang="scss">
@import "../../styles/carbon-utils";

.progress {
  margin-top: 1rem;
  margin-bottom: 3rem;
}

// ns8-ui-lib lets the modal grow with its content (max-height: none, 120px
// margins) and scroll with the page: a long step (the OpenLDAP form) pushes
// the buttons below the fold. Keep the modal within the viewport: the content
// scrolls (Carbon: overflow-y auto) between the header and the buttons.
@media (min-width: $breakpoint-medium) {
  .first-configuration-wizard ::v-deep .bx--modal-container {
    max-height: calc(100vh - 6rem);
    margin-top: 3rem;
    margin-bottom: 3rem;
  }
}
</style>
