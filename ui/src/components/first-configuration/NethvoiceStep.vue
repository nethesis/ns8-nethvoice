<!--
  Copyright (C) 2025 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <div>
    <template v-if="!isConfigureModuleValidationCompleted">
      <NsInlineNotification
        v-if="isProxyAlreadyConfigured"
        kind="info"
        :title="$t('welcome.proxy.proxy_already_configured_on_node')"
        :description="
          $t('welcome.proxy.proxy_already_configured_on_node_description')
        "
        :showCloseButton="false"
      />
      <div class="mg-bottom-lg">
        {{ $t("welcome.configure_nethvoice_application") }}
      </div>
      <cv-form>
        <NsTextInput
          :label="$t('settings.nethvoice_host')"
          v-model="nethvoice_host"
          :placeholder="$t('common.eg_value', { value: 'voice.example.com' })"
          :disabled="loading.configureModule"
          :invalid-message="error.nethvoice_host"
          ref="nethvoice_host"
        />
        <NsTextInput
          :label="$t('settings.nethcti_ui_host')"
          v-model="nethcti_ui_host"
          :placeholder="$t('common.eg_value', { value: 'cti.example.com' })"
          :disabled="loading.configureModule"
          :invalid-message="error.nethcti_ui_host"
          ref="nethcti_ui_host"
        />
        <!-- let's encrypt toggle -->
        <NsToggle
          value="letsEncrypt"
          :label="$t('settings.request_le_certificates')"
          v-model="isLetsEncryptEnabled"
          :disabled="loading.configureModule"
        >
          <template #tooltip>
            <div class="mg-bottom-sm">
              {{ $t("settings.request_le_certificates_tooltip") }}
            </div>
            <div class="mg-bottom-sm">
              <cv-link @click="goToCertificates">
                {{ core.$t("apps_lets_encrypt.go_to_tls_certificates") }}
              </cv-link>
            </div>
          </template>
          <template slot="text-left">{{ $t("common.disabled") }}</template>
          <template slot="text-right">{{ $t("common.enabled") }}</template>
        </NsToggle>
        <!-- disabling let's encrypt warning -->
        <NsInlineNotification
          v-if="isLetsEncryptCurrentlyEnabled && !isLetsEncryptEnabled"
          kind="warning"
          :title="core.$t('apps_lets_encrypt.lets_encrypt_disabled_warning')"
          :description="
            core.$t(
              'apps_lets_encrypt.lets_encrypt_disabled_warning_description',
              {
                node: this.instanceStatus.node_ui_name
                  ? this.instanceStatus.node_ui_name
                  : this.instanceStatus.node,
              }
            )
          "
          :showCloseButton="false"
        />
        <NsComboBox
          v-model.trim="timezone"
          :autoFilter="true"
          :autoHighlight="true"
          :title="$t('settings.timezone')"
          :label="$t('settings.timezone_placeholder')"
          :options="timezoneOptions"
          :userInputLabel="core.$t('settings.user_input_l')"
          :acceptUserInput="false"
          :showItemType="true"
          :invalid-message="error.timezone"
          :disabled="loading.configureModule"
          tooltipAlignment="start"
          tooltipDirection="top"
          light
          ref="timezone"
        >
          <template slot="tooltip">
            {{ $t("settings.timezone_tooltip") }}
          </template>
        </NsComboBox>
        <NsPasswordInput
          :newPasswordLabel="$t('settings.admin_password')"
          :confirmPasswordLabel="$t('settings.confirm_admin_password')"
          v-model="nethvoice_admin_password"
          @passwordValidation="onPasswordValidation"
          :newPasswordInvalidMessage="error.nethvoice_admin_password"
          :confirmPasswordInvalidMessage="error.confirm_admin_password"
          :passwordHideLabel="core.$t('password.hide_password')"
          :passwordShowLabel="core.$t('password.show_password')"
          :lengthLabel="core.$t('password.long_enough')"
          :lowercaseLabel="core.$t('password.lowercase_letter')"
          :uppercaseLabel="core.$t('password.uppercase_letter')"
          :numberLabel="core.$t('password.number')"
          :symbolLabel="core.$t('password.symbol')"
          :equalLabel="core.$t('password.equal')"
          :focus="focusPasswordField"
          :disabled="loading.configureModule"
          light
        />
        <!-- the account provider is chosen in a previous step: another
             NethVoice instance may have taken it meanwhile -->
        <NsInlineNotification
          v-if="error.user_domain"
          kind="error"
          :title="$t('welcome.account_provider')"
          :description="error.user_domain"
          :showCloseButton="false"
        />
        <NsInlineNotification
          v-if="validationErrorDetails.length"
          kind="error"
          :title="core.$t('apps_lets_encrypt.cannot_obtain_certificate')"
          :showCloseButton="false"
        >
          <template #description>
            <div class="flex flex-col gap-2">
              <div
                v-for="(detail, index) in validationErrorDetails"
                :key="index"
              >
                {{ detail }}
              </div>
            </div>
          </template>
        </NsInlineNotification>
      </cv-form>
    </template>
    <template v-else>
      <!-- configuring nethvoice -->
      <NsEmptyState
        :title="$t('welcome.configuring_nethvoice')"
        :animationData="GearsLottie"
        animationTitle="gears"
        :loop="true"
      />
      <NsProgressBar
        :value="configuringNethvoiceProgress"
        :indeterminate="!configuringNethvoiceProgress"
        class="mg-bottom-md"
      />
    </template>
    <NsInlineNotification
      v-if="error.setAdminPassword"
      kind="error"
      :title="$t('settings.set_password')"
      :description="error.setAdminPassword"
      :showCloseButton="false"
    />
    <NsInlineNotification
      v-if="error.configureModule"
      kind="error"
      :title="
        $t('settings.configure_instance', {
          instance: this.instanceName,
        })
      "
      :description="error.configureModule"
      :showCloseButton="false"
    />
  </div>
</template>

<script>
import {
  UtilService,
  TaskService,
  IconService,
  LottieService,
} from "@nethserver/ns8-ui-lib";
import { mapState } from "vuex";
import to from "await-to-js";

export default {
  name: "NethvoiceStep",
  mixins: [UtilService, TaskService, IconService, LottieService],
  props: {
    accountProvider: {
      type: Object,
      default: null,
    },
    isProxyAlreadyConfigured: {
      type: Boolean,
      default: false,
    },
  },
  data() {
    return {
      nethvoice_host: "",
      nethcti_ui_host: "",
      isLetsEncryptEnabled: false,
      isLetsEncryptCurrentlyEnabled: false,
      validationErrorDetails: [],
      timezone: "",
      timezoneOptions: [],
      nethvoice_admin_password: "",
      passwordValidation: null,
      configuringNethvoiceProgress: 0,
      focusPasswordField: { element: "" },
      isConfigureModuleValidationCompleted: false,
      // the values of the last configuration that completed, and of the one
      // running: coming back from the last step, "Next" with the same values
      // moves on without configuring again
      configuredValues: "",
      runningValues: "",
      loading: {
        configureModule: false,
        setAdminPassword: false,
      },
      error: {
        nethvoice_host: "",
        nethcti_ui_host: "",
        timezone: "",
        nethvoice_admin_password: "",
        configureModule: "",
        setAdminPassword: "",
        user_domain: "",
      },
    };
  },
  computed: {
    ...mapState(["core", "instanceName", "instanceStatus", "defaults"]),
  },
  watch: {
    "loading.configureModule": {
      immediate: true,
      handler() {
        this.emitNavigation();
      },
    },
  },
  // kept alive by the wizard: coming back from the previous steps keeps what
  // was typed here
  activated() {
    if (!this.loading.configureModule) {
      this.isConfigureModuleValidationCompleted = false;
    }
    this.$emit("set-next-label", this.$t("common.next"));
    this.emitNavigation();
  },
  created() {
    this.timezoneOptions = this.defaults.accepted_timezone_list.map((tz) => {
      return {
        name: tz,
        value: tz,
        label: tz,
      };
    });

    // set timezone
    this.$nextTick(() => {
      this.timezone = this.defaults.local_timezone;
    });

    this.$emit("set-next-label", this.$t("common.next"));
    this.focusElement("nethvoice_host");
  },
  methods: {
    emitNavigation() {
      const busy = this.loading.configureModule;
      this.$emit("set-next-loading", busy);
      this.$emit("set-next-enabled", !busy);
      this.$emit("set-previous-enabled", !busy);
    },
    validateConfigureModule() {
      this.nethvoice_host = this.nethvoice_host.toLowerCase();
      this.nethcti_ui_host = this.nethcti_ui_host.toLowerCase();
      this.clearErrors();
      this.validationErrorDetails = [];
      let isValidationOk = true;

      if (!this.nethvoice_host) {
        this.error.nethvoice_host = this.$t("error.required");

        if (isValidationOk) {
          this.focusElement("nethvoice_host");
          isValidationOk = false;
        }
      }

      if (!this.nethcti_ui_host) {
        this.error.nethcti_ui_host = this.$t("error.required");

        if (isValidationOk) {
          this.focusElement("nethcti_ui_host");
          isValidationOk = false;
        }
      }

      if (!this.timezone) {
        this.error.timezone = this.$t("error.required");
        isValidationOk = false;
      }

      if (this.nethvoice_host && this.nethvoice_host === this.nethcti_ui_host) {
        this.error.nethvoice_host = this.$t("error.same_host");
        this.error.nethcti_ui_host = this.$t("error.same_host");

        if (isValidationOk) {
          this.focusElement("nethvoice_host");
          isValidationOk = false;
        }
      }

      // password validation

      if (!this.nethvoice_admin_password) {
        this.error.nethvoice_admin_password = this.$t("common.required");

        if (isValidationOk) {
          this.focusPasswordField = { element: "newPassword" };
          isValidationOk = false;
        }
      } else {
        if (
          !this.passwordValidation.isLengthOk ||
          !this.passwordValidation.isLowercaseOk ||
          !this.passwordValidation.isUppercaseOk ||
          !this.passwordValidation.isNumberOk ||
          !this.passwordValidation.isSymbolOk
        ) {
          if (!this.error.nethvoice_admin_password) {
            this.error.nethvoice_admin_password = this.core.$t(
              "password.password_not_secure"
            );
          }

          if (isValidationOk) {
            this.focusPasswordField = { element: "newPassword" };
            isValidationOk = false;
          }
        }

        if (!this.passwordValidation.isEqualOk) {
          if (!this.error.nethvoice_admin_password) {
            this.error.nethvoice_admin_password = this.core.$t(
              "password.passwords_do_not_match"
            );
          }

          if (!this.error.confirm_admin_password) {
            this.error.confirm_admin_password = this.core.$t(
              "password.passwords_do_not_match"
            );
          }

          if (isValidationOk) {
            this.focusPasswordField = { element: "confirmPassword" };
            isValidationOk = false;
          }
        }
      }
      return isValidationOk;
    },
    configureModuleValidationFailed(validationErrors, taskContext) {
      this.loading.configureModule = false;

      // unregister to task progress
      this.core.$root.$off(
        `${taskContext.action}-progress-${taskContext.extra.eventId}`
      );

      for (const validationError of validationErrors) {
        if (validationError.details) {
          // show inline error notification with details
          this.validationErrorDetails = validationError.details
            .split("\n")
            .filter((detail) => detail.trim() !== "");
        } else {
          const param = validationError.parameter;

          // set i18n error message
          this.error[param] = this.validationErrorMessage(validationError);
        }
      }
    },
    validationErrorMessage(validationError) {
      const inUse = (this.defaults && this.defaults.user_domains_in_use) || {};
      const instances =
        validationError.error === "user_domain_in_use" &&
        inUse[validationError.value];
      if (instances && instances.length) {
        // name the instances using the domain, when known
        return this.$t("settings.user_domain_in_use_by", {
          instances: instances.join(", "),
        });
      }
      return this.$t("settings." + validationError.error);
    },
    goToCertificates() {
      this.core.$router.push("/settings/tls-certificates");
    },
    onPasswordValidation(passwordValidation) {
      this.passwordValidation = passwordValidation;
    },
    next() {
      this.startConfiguration();
    },
    currentValues() {
      return JSON.stringify([
        this.accountProvider && this.accountProvider.domain,
        this.nethvoice_host,
        this.nethcti_ui_host,
        this.isLetsEncryptEnabled,
        this.timezone,
        this.nethvoice_admin_password,
      ]);
    },
    startConfiguration() {
      const isValidationOk = this.validateConfigureModule();
      if (!isValidationOk) {
        return;
      }
      const values = this.currentValues();
      if (values === this.configuredValues) {
        this.$emit("finish");
        return;
      }
      this.runningValues = values;
      this.configureModule();
      // can be called concurrently
      this.setAdminPassword();
    },
    async setAdminPassword() {
      this.error.setAdminPassword = "";
      this.loading.setAdminPassword = true;
      const taskAction = "set-nethvoice-admin-password";
      const eventId = this.getUuid();

      // register to task error
      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.setAdminPasswordAborted
      );

      // register to task completion
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.setAdminPasswordCompleted
      );

      const res = await to(
        this.createModuleTaskForApp(this.instanceName, {
          action: taskAction,
          data: {
            nethvoice_admin_password: this.nethvoice_admin_password,
          },
          extra: {
            title: this.$t("settings.set_password"),
            description: this.$t("common.processing"),
            eventId,
            isNotificationHidden: true,
          },
        })
      );
      const err = res[0];

      if (err) {
        console.error(`error creating task ${taskAction}`, err);
        this.error.setAdminPassword = this.getErrorMessage(err);
        this.loading.setAdminPassword = false;
        return;
      }
    },
    setAdminPasswordAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.setAdminPassword = this.$t("error.generic_error");
      this.loading.setAdminPassword = false;
    },
    setAdminPasswordCompleted() {
      this.loading.setAdminPassword = false;
    },
    async configureModule() {
      this.error.configureModule = "";
      this.loading.configureModule = true;
      const taskAction = "configure-module";
      const eventId = this.getUuid();
      this.configuringNethvoiceProgress = 0;

      // register to task error
      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.configureModuleAborted
      );

      // register to task validation
      this.core.$root.$once(
        `${taskAction}-validation-failed-${eventId}`,
        this.configureModuleValidationFailed
      );
      this.core.$root.$once(
        `${taskAction}-validation-ok-${eventId}`,
        this.configureModuleValidationOk
      );

      // register to task completion
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.configureModuleCompleted
      );

      // register to task progress to update progress bar
      this.core.$root.$on(
        `${taskAction}-progress-${eventId}`,
        this.configureModuleProgress
      );

      const data = {
        nethvoice_host: this.nethvoice_host,
        nethcti_ui_host: this.nethcti_ui_host,
        lets_encrypt: this.isLetsEncryptEnabled,
        user_domain: this.accountProvider.domain,
        reports_international_prefix: "+39",
        timezone: this.timezone,
      };
      // admin_user is not sent: configure-module keeps the current
      // administrator (none on a new instance). The last step of the wizard
      // offers to choose one with set-admin-user

      const res = await to(
        this.createModuleTaskForApp(this.instanceName, {
          action: taskAction,
          data,
          extra: {
            title: this.$t("settings.configure_instance", {
              instance: this.instanceName,
            }),
            description: this.$t("common.processing"),
            eventId,
            isProgressNotified: true,
          },
        })
      );
      const err = res[0];

      if (err) {
        console.error(`error creating task ${taskAction}`, err);
        this.error.configureModule = this.getErrorMessage(err);
        this.loading.configureModule = false;
        return;
      }
    },
    configureModuleAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.configureModule = this.$t("error.generic_error");
      this.loading.configureModule = false;

      // unregister to task progress
      this.core.$root.$off(
        `${taskContext.action}-progress-${taskContext.extra.eventId}`
      );
    },
    configureModuleValidationOk() {
      // show progress animation
      this.isConfigureModuleValidationCompleted = true;
    },
    configureModuleProgress(progress) {
      this.configuringNethvoiceProgress = progress;
    },
    configureModuleCompleted(taskContext) {
      this.loading.configureModule = false;
      this.configuredValues = this.runningValues;

      // emit to parent that configuration is finished
      this.$emit("finish");

      // unregister to task progress
      this.core.$root.$off(
        `${taskContext.action}-progress-${taskContext.extra.eventId}`
      );

      // reload config in Settings view
      this.$root.$emit("reloadConfig");
    },
  },
};
</script>

<style scoped lang="scss">
@import "../../styles/carbon-utils";
</style>
