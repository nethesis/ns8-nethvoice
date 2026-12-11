<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <div>
    <div class="mg-bottom-lg">
      {{ $t("welcome.admin_user_step_description") }}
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
    <template v-else>
      <NsComboBox
        v-model="selected"
        :title="$t('settings.admin_user_optional')"
        :label="
          loading.domainUsers
            ? $t('settings.admin_user_loading')
            : $t('settings.admin_user_placeholder')
        "
        :options="options"
        :autoFilter="true"
        :autoHighlight="true"
        :acceptUserInput="false"
        :disabled="loading.domainUsers"
        :invalid-message="adminUserError"
        light
        ref="admin_user"
      />
    </template>
    <!-- continuing without an administrator is allowed, also when the users
         cannot be listed -->
    <NsInlineNotification
      v-if="(isLoaded && options.length && !selected) || error.domainUsers"
      kind="info"
      :title="$t('settings.admin_user_not_set_title')"
      :description="$t('welcome.admin_user_skip_description')"
      :showCloseButton="false"
    />
  </div>
</template>

<script>
import { UtilService, TaskService, IconService } from "@nethserver/ns8-ui-lib";
import { mapState } from "vuex";
import to from "await-to-js";
import DomainUsersService from "@/mixins/domainUsers";
import { NETHVOICE_STEP } from "./FirstConfigurationModal.vue";

export default {
  name: "AdminUserStep",
  mixins: [UtilService, TaskService, IconService, DomainUsersService],
  props: {
    accountProvider: {
      type: Object,
      default: null,
    },
    // the administrator chosen so far, kept by the wizard across steps
    adminUser: {
      type: String,
      default: "",
    },
    // configure-module refused adminUser
    adminUserError: {
      type: String,
      default: "",
    },
  },
  data() {
    return {
      selected: this.adminUser,
      options: [],
      isLoaded: false,
      loading: {
        domainUsers: false,
      },
      error: {
        domainUsers: "",
      },
    };
  },
  computed: {
    ...mapState(["core", "configuration"]),
    domain() {
      return (this.accountProvider && this.accountProvider.domain) || "";
    },
  },
  watch: {
    "loading.domainUsers": {
      immediate: true,
      handler(newVal) {
        this.$emit("set-next-enabled", !newVal);
        this.$emit("set-previous-enabled", !newVal);
      },
    },
    selected(value) {
      if (value !== this.adminUser) {
        this.$emit("set-admin-user", value || "");
      }
    },
    adminUserError(message) {
      if (message) {
        this.focusElement("admin_user");
      }
    },
  },
  created() {
    this.$emit("set-next-loading", false);
    this.$emit("set-next-label", this.$t("common.next"));

    // resumed wizard: an administrator may already be set for this domain
    if (
      !this.selected &&
      this.configuration &&
      this.configuration.admin_user &&
      this.configuration.user_domain === this.domain
    ) {
      this.selected = this.configuration.admin_user;
    }
    this.loadUsers();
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
        // the administrator can be chosen later in Settings
        this.error.domainUsers = err.message;
        this.selected = "";
        return;
      }
      this.options = options;
      this.isLoaded = true;

      if (
        this.selected &&
        !this.adminUserError &&
        !options.find((option) => option.value === this.selected)
      ) {
        // not a user of this domain (anymore); a refused value stays, next
        // to its error
        this.selected = "";
      }
      this.showAdminUserLabel("admin_user", this.selected);

      if (this.adminUserError) {
        this.focusElement("admin_user");
      }
    },
    goToDomainUsers() {
      this.core.$router.push(`/domains/${this.domain}`);
    },
    next() {
      if (this.loading.domainUsers) {
        return;
      }
      this.$emit("set-admin-user", this.selected || "");
      this.$emit("set-step", NETHVOICE_STEP);
    },
  },
};
</script>

<style scoped lang="scss">
@import "../../styles/carbon-utils";
</style>
