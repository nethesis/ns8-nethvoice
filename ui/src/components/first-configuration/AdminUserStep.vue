<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <div>
    <!-- last step, shown after configure-module succeeded: choosing the
         NethVoice administrator is optional, "Not now" and the close button
         end the wizard without it -->
    <h4 class="mg-bottom-md">
      {{ $t("welcome.new_interface_title") }}
    </h4>
    <div class="mg-bottom-lg">
      {{ $t("welcome.new_interface_description") }}
    </div>
    <NsInlineNotification
      v-if="error.domainUsers"
      kind="error"
      :title="$t('action.list-domain-users')"
      :description="error.domainUsers"
      :actionLabel="$t('settings.retry')"
      @action="loadUsers"
      :showCloseButton="false"
    />
    <!-- no user of the domain can be the administrator: every name is
         reserved (admin, guest, krbtgt, ldapservice, support-*) or one the
         two-factor client cannot represent. Rare: the administrator user of
         a new OpenLDAP domain is not reserved -->
    <NsInlineNotification
      v-else-if="isLoaded && !options.length"
      kind="info"
      :title="$t('welcome.no_admin_user_candidates')"
      :showCloseButton="false"
    >
      <template #description>
        <i18n path="welcome.no_admin_user_candidates_description" tag="div">
          <template v-slot:domain>{{ domain }}</template>
          <template v-slot:domainsAndUsers>
            <cv-link @click="goToDomainUsers">
              {{ core.$t("domains.title") }}
            </cv-link>
          </template>
        </i18n>
      </template>
    </NsInlineNotification>
    <cv-form v-else @submit.prevent="next">
      <NsComboBox
        v-model="selected"
        :title="$t('welcome.nethvoice_administrator')"
        :label="
          loading.domainUsers
            ? $t('settings.admin_user_loading')
            : $t('settings.admin_user_placeholder')
        "
        :options="options"
        :autoFilter="true"
        :autoHighlight="true"
        :acceptUserInput="false"
        :disabled="loading.domainUsers || loading.setAdminUser"
        :invalid-message="error.admin_user"
        light
        ref="admin_user"
      />
    </cv-form>
    <NsInlineNotification
      v-if="error.setAdminUser"
      kind="error"
      :title="$t('action.set-admin-user')"
      :description="error.setAdminUser"
      :showCloseButton="false"
    />
  </div>
</template>

<script>
import { UtilService, TaskService, IconService } from "@nethserver/ns8-ui-lib";
import { mapState } from "vuex";
import to from "await-to-js";
import DomainUsersService from "@/mixins/domainUsers";

export default {
  name: "AdminUserStep",
  mixins: [UtilService, TaskService, IconService, DomainUsersService],
  props: {
    // the account provider just bound by configure-module
    accountProvider: {
      type: Object,
      default: null,
    },
  },
  data() {
    return {
      selected: "",
      options: [],
      isLoaded: false,
      // listeners of the running set-admin-user task, removed when the
      // wizard closes before its end
      taskListeners: [],
      loading: {
        domainUsers: false,
        setAdminUser: false,
      },
      error: {
        domainUsers: "",
        admin_user: "",
        setAdminUser: "",
      },
    };
  },
  computed: {
    ...mapState(["core", "instanceName"]),
    domain() {
      return (this.accountProvider && this.accountProvider.domain) || "";
    },
    canSetAdminUser() {
      return (
        !!this.selected &&
        !this.loading.domainUsers &&
        !this.loading.setAdminUser
      );
    },
  },
  watch: {
    canSetAdminUser: {
      immediate: true,
      handler(value) {
        this.$emit("set-next-enabled", value);
      },
    },
    "loading.setAdminUser"(value) {
      this.$emit("set-next-loading", value);
    },
    selected() {
      this.error.admin_user = "";
      this.error.setAdminUser = "";
    },
  },
  created() {
    this.$emit("set-next-loading", false);
    this.$emit("set-next-label", this.$t("welcome.set_admin_user"));
    this.loadUsers();
  },
  beforeDestroy() {
    this.removeTaskListeners();
  },
  methods: {
    async loadUsers() {
      this.error.domainUsers = "";
      this.isLoaded = false;
      if (!this.domain) {
        return;
      }
      this.loading.domainUsers = true;
      const [err, options] = await to(this.listAdminUserOptions(this.domain));
      this.loading.domainUsers = false;

      if (err) {
        this.error.domainUsers = err.message;
        this.selected = "";
        return;
      }
      this.options = options;
      this.isLoaded = true;

      if (
        this.selected &&
        !options.find((option) => option.value === this.selected)
      ) {
        this.selected = "";
      }
      this.showAdminUserLabel("admin_user", this.selected);
      this.focusElement("admin_user");
    },
    goToDomainUsers() {
      this.core.$router.push(`/domains/${this.domain}`);
    },
    next() {
      if (!this.canSetAdminUser) {
        return;
      }
      this.setAdminUser();
    },
    listenTask(event, handler) {
      this.core.$root.$once(event, handler);
      this.taskListeners.push([event, handler]);
    },
    removeTaskListeners() {
      for (const [event, handler] of this.taskListeners) {
        this.core.$root.$off(event, handler);
      }
      this.taskListeners = [];
    },
    async setAdminUser() {
      this.error.admin_user = "";
      this.error.setAdminUser = "";
      this.loading.setAdminUser = true;
      const taskAction = "set-admin-user";
      const eventId = this.getUuid();

      this.listenTask(
        `${taskAction}-aborted-${eventId}`,
        this.setAdminUserAborted
      );
      this.listenTask(
        `${taskAction}-validation-failed-${eventId}`,
        this.setAdminUserValidationFailed
      );
      // the first step stores the administrator; the task then waits for
      // the restart of FreePBX, as soon as there are no active calls. The
      // wizard ends here: the Settings page shows the restart while it is
      // pending, the task notification any later failure
      this.listenTask(
        `${taskAction}-validation-ok-${eventId}`,
        this.setAdminUserValidationOk
      );
      this.listenTask(
        `${taskAction}-completed-${eventId}`,
        this.setAdminUserValidationOk
      );

      const res = await to(
        this.createModuleTaskForApp(this.instanceName, {
          action: taskAction,
          data: { admin_user: this.selected },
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
        this.removeTaskListeners();
        this.error.setAdminUser = this.getErrorMessage(err);
        this.loading.setAdminUser = false;
      }
    },
    setAdminUserValidationFailed(validationErrors) {
      this.removeTaskListeners();
      this.loading.setAdminUser = false;
      for (const validationError of validationErrors) {
        if (validationError.parameter === "admin_user") {
          this.error.admin_user = this.$t("settings." + validationError.error);
        }
      }
      this.focusElement("admin_user");
    },
    setAdminUserAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.removeTaskListeners();
      this.error.setAdminUser = this.adminErrorMessage(taskResult);
      this.loading.setAdminUser = false;
    },
    setAdminUserValidationOk() {
      this.removeTaskListeners();
      this.loading.setAdminUser = false;
      // reload config in Settings view
      this.$root.$emit("reloadConfig");
      this.$emit("finish");
    },
  },
};
</script>

<style scoped lang="scss">
@import "../../styles/carbon-utils";
</style>
