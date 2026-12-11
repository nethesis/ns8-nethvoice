<!--
  Copyright (C) 2025 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <div>
    <NsInlineNotification
      v-if="error.listUserDomains"
      kind="error"
      :title="core.$t('action.list-user-domains')"
      :description="error.listUserDomains"
      :showCloseButton="false"
    />
    <cv-skeleton-text
      v-if="loading.listUserDomains"
      :paragraph="true"
      heading
      :line-count="7"
    ></cv-skeleton-text>
    <template v-else-if="!domains.length">
      <!-- no user domain configured -->
      <NsEmptyState :title="$t('welcome.no_domain_configured')">
        <template #pictogram>
          <GroupPictogram />
        </template>
        <template #description>
          <div>
            <i18n path="welcome.no_domain_configured_description" tag="span">
              <template v-slot:domainsAndUsers>
                <cv-link @click="goToDomainsAndUsers">
                  {{ core.$t("domains.title") }}
                </cv-link>
              </template>
            </i18n>
          </div>
        </template>
      </NsEmptyState>
    </template>
    <template v-else>
      <!-- there are user domains configured -->
      <div class="flex flex-col gap-4">
        <div>
          <i18n path="welcome.account_provider_step_description" tag="span">
            <template v-slot:domainsAndUsers>
              <cv-link @click="goToDomainsAndUsers">
                {{ core.$t("domains.title") }}
              </cv-link>
            </template>
            <template v-slot:node>{{ nodeLabel }}</template>
          </i18n>
        </div>
        <div>
          <label class="bx--label">
            {{ $t("welcome.account_provider_type") }}
          </label>
          <cv-radio-group :vertical="true">
            <!-- disabled when every account provider is used by another
                 NethVoice instance -->
            <cv-radio-button
              ref="radioVal"
              :label="$t('welcome.use_existing_provider')"
              value="use_existing_provider"
              v-model="accountProviderType"
              :disabled="!availableDomains.length"
            />
            <cv-radio-button
              ref="radioVal"
              :label="
                $t('welcome.create_openldap_provider', { node: this.nodeLabel })
              "
              value="create_openldap"
              v-model="accountProviderType"
            />
          </cv-radio-group>
          <div v-if="!availableDomains.length" class="bx--form__helper-text">
            {{ $t("welcome.every_provider_in_use") }}
          </div>
        </div>
        <!-- a user domain belongs to one NethVoice instance: the ones of
             other instances are listed but disabled. NsComboBox has no
             disabled items, a native select has -->
        <cv-select
          v-if="accountProviderType == 'use_existing_provider'"
          v-model="domainName"
          :invalid-message="error.accountProvider"
          :label="$t('welcome.account_provider')"
          :disabled="loading.listUserDomains"
          light
          ref="accountProvider"
        >
          <cv-select-option value="" disabled hidden>{{
            loading.listUserDomains
              ? $t("common.loading")
              : $t("welcome.account_provider_placeholder")
          }}</cv-select-option>
          <cv-select-option
            v-for="option in accountProviderOptions"
            :key="option.value"
            :value="option.value"
            :disabled="option.disabled"
            >{{ option.label }}</cv-select-option
          >
        </cv-select>
      </div>
      <div class="mb-12rem"></div>
    </template>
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
import { OPENLDAP_STEP, PROXY_STEP } from "./FirstConfigurationModal.vue";
import { userDomainLabel } from "@/lib/userDomains";

export default {
  name: "AccountProviderStep",
  mixins: [UtilService, TaskService, IconService, LottieService],
  props: {
    nodeLabel: {
      type: String,
      required: true,
    },
    // this prop has a value only when coming back from ProxyStep
    accountProvider: {
      type: Object,
      default: null,
    },
  },
  data() {
    return {
      domains: [],
      accountProviderType: "",
      domainName: "",
      isDomainsLoaded: false,
      loading: {
        listUserDomains: false,
      },
      error: {
        accountProvider: "",
        listUserDomains: "",
      },
    };
  },
  computed: {
    ...mapState(["core", "defaults"]),
    // domain -> other NethVoice instances using it (get-defaults)
    userDomainsInUse() {
      return (this.defaults && this.defaults.user_domains_in_use) || {};
    },
    // a user domain belongs to one NethVoice instance
    availableDomains() {
      return this.domains.filter(
        (domain) => !this.userDomainsInUse[domain.name]
      );
    },
    // every user domain: those of other NethVoice instances are disabled
    // and name them
    accountProviderOptions() {
      return this.domains.map((domain) => {
        const label = userDomainLabel(domain, (key) => this.$t(key));
        const instances = this.userDomainsInUse[domain.name];
        if (!instances || !instances.length) {
          return {
            name: domain.name,
            value: domain.name,
            label,
            disabled: false,
          };
        }
        return {
          name: domain.name,
          value: domain.name,
          label: this.$t("settings.user_domain_used_by_option", {
            domain: label,
            instances: instances.join(", "),
          }),
          disabled: true,
        };
      });
    },
    isNextEnabled() {
      return (
        this.isDomainsLoaded &&
        !this.loading.listUserDomains &&
        !this.error.listUserDomains
      );
    },
    selectedAccountProvider() {
      return this.availableDomains.find(
        (domain) => domain.name === this.domainName
      );
    },
  },
  watch: {
    // Next waits for the list of the account providers
    isNextEnabled: {
      immediate: true,
      handler(enabled) {
        this.$emit("set-next-enabled", enabled);
      },
    },
    isDomainsLoaded: {
      immediate: true,
      handler() {
        this.updateNextButtonLabel();
      },
    },
    accountProviderType: {
      immediate: true,
      handler() {
        this.updateNextButtonLabel();
        this.$emit("change-account-provider-type", this.accountProviderType);
      },
    },
    // get-defaults may complete after list-user-domains, when the user
    // may have already chosen: only drop a domain that became unavailable
    userDomainsInUse() {
      if (this.isDomainsLoaded) {
        this.dropUnavailableDomain();
      }
    },
  },
  created() {
    this.listUserDomains();
    this.$emit("set-previous-enabled", false);
    this.$emit("set-next-loading", false);
  },
  methods: {
    updateNextButtonLabel() {
      // the generic label until the account providers are known
      if (
        this.isDomainsLoaded &&
        (!this.domains.length || this.accountProviderType == "create_openldap")
      ) {
        this.$emit("set-next-label", this.$t("welcome.install_openldap"));
      } else {
        this.$emit("set-next-label", this.$t("common.next"));
      }
    },
    goToDomainsAndUsers() {
      this.core.$router.push("/domains");
    },
    async listUserDomains() {
      this.loading.listUserDomains = true;
      this.error.listUserDomains = "";
      const taskAction = "list-user-domains";
      const eventId = this.getUuid();

      // register to task error
      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.listUserDomainsAborted
      );

      // register to task completion
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.listUserDomainsCompleted
      );

      const res = await to(
        this.createClusterTaskForApp({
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
        this.error.listUserDomains = this.getErrorMessage(err);
        this.loading.listUserDomains = false;
        return;
      }
    },
    listUserDomainsAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.listUserDomains = this.$t("error.generic_error");
      this.loading.listUserDomains = false;
    },
    listUserDomainsCompleted(taskContext, taskResult) {
      this.loading.listUserDomains = false;
      this.domains = taskResult.output.domains;
      this.selectDomain();
      this.isDomainsLoaded = true;
    },
    dropUnavailableDomain() {
      if (
        this.domainName &&
        !this.availableDomains.find((domain) => domain.name === this.domainName)
      ) {
        // used by another NethVoice instance
        this.domainName = "";
      }
      if (
        !this.availableDomains.length &&
        this.accountProviderType == "use_existing_provider"
      ) {
        // nothing left to choose
        this.accountProviderType = "create_openldap";
      }
    },
    selectDomain() {
      this.dropUnavailableDomain();

      if (this.availableDomains.length) {
        this.accountProviderType = "use_existing_provider";

        if (this.availableDomains.length == 1) {
          // auto select the only available domain (the options list the
          // disabled ones too)
          this.$nextTick(() => {
            this.domainName = this.availableDomains[0].name;
          });
        } else if (
          this.accountProvider &&
          this.availableDomains.find(
            (domain) => domain.name === this.accountProvider.domain
          )
        ) {
          // coming back from ProxyStep, restore previous selection
          this.domainName = this.accountProvider.domain;
        }
      } else {
        // no domain, or every domain is used by another NethVoice instance
        this.accountProviderType = "create_openldap";
      }
    },
    next() {
      if (!this.validateSelectAccountProvider()) {
        return;
      }

      if (
        !this.domains.length ||
        this.accountProviderType == "create_openldap"
      ) {
        this.$emit("set-step", OPENLDAP_STEP);
      } else {
        this.$emit("set-account-provider", {
          id: this.selectedAccountProvider.providers[0].id,
          domain: this.domainName,
          internal: this.selectedAccountProvider.location === "internal",
        });
        this.$emit("set-step", PROXY_STEP);
      }
    },
    validateSelectAccountProvider() {
      this.error.accountProvider = "";
      let isValidationOk = true;

      if (
        this.accountProviderType == "use_existing_provider" &&
        !this.selectedAccountProvider
      ) {
        this.error.accountProvider = this.$t("common.required");
        isValidationOk = false;
      }
      return isValidationOk;
    },
  },
};
</script>

<style scoped lang="scss">
@import "../../styles/carbon-utils";
</style>
