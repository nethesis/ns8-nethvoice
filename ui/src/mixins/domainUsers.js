//
// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: GPL-3.0-or-later
//

// The users of a user domain who can be the NethVoice administrator, shared
// by the Settings page and the first configuration wizard, with the messages
// of the failures of the administrator actions. The component must also use the UtilService and TaskService mixins of ns8-ui-lib.

import to from "await-to-js";

// Same rule as name_allowed() in imageroot/pypkg/nethvoice_admin_user.py
// (keep them aligned): the backend refuses the other names anyway, they are
// left out of the list so they cannot be chosen.
const ADMIN_USER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,189}$/;
const ADMIN_USER_RESERVED = ["admin", "guest", "krbtgt", "ldapservice"];
const ADMIN_USER_RESERVED_PREFIX = "support-";

export function isAdminUserNameAllowed(username) {
  const lower = username.toLowerCase();
  return (
    ADMIN_USER_PATTERN.test(username) &&
    !username.includes("..") &&
    !ADMIN_USER_RESERVED.includes(lower) &&
    !lower.startsWith(ADMIN_USER_RESERVED_PREFIX)
  );
}

// list-domain-users output -> NsComboBox options, sorted by label
export function adminUserOptions(users) {
  return (users || [])
    .filter((user) => isAdminUserNameAllowed(user.user))
    .map((user) => ({
      name: user.user,
      value: user.user,
      label: user.display_name
        ? `${user.display_name} (${user.user})`
        : user.user,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export default {
  methods: {
    // Resolve with the combobox options of the users of domain who can be
    // the NethVoice administrator; reject with an Error whose message can be
    // shown to the user.
    listAdminUserOptions(domain) {
      return new Promise((resolve, reject) => {
        const taskAction = "list-domain-users";
        const eventId = this.getUuid();
        const abortedEvent = `${taskAction}-aborted-${eventId}`;
        const completedEvent = `${taskAction}-completed-${eventId}`;

        // only one of the two events fires: each handler removes the other
        // listener, which would otherwise stay registered forever
        const onAborted = (taskResult) => {
          this.core.$root.$off(completedEvent, onCompleted);
          console.error(`${taskAction} aborted`, taskResult);
          reject(new Error(this.$t("error.generic_error")));
        };
        const onCompleted = (taskContext, taskResult) => {
          this.core.$root.$off(abortedEvent, onAborted);
          resolve(adminUserOptions(taskResult.output.users));
        };
        this.core.$root.$once(abortedEvent, onAborted);
        this.core.$root.$once(completedEvent, onCompleted);

        to(
          this.createClusterTaskForApp({
            action: taskAction,
            data: { domain },
            extra: {
              title: this.$t("action." + taskAction),
              isNotificationHidden: true,
              eventId,
            },
          })
        ).then(([err]) => {
          if (err) {
            console.error(`error creating task ${taskAction}`, err);
            this.core.$root.$off(abortedEvent, onAborted);
            this.core.$root.$off(completedEvent, onCompleted);
            reject(new Error(this.getErrorMessage(err)));
          }
        });
      });
    },
    // {"error": code} written by the administrator actions on failure
    taskErrorCode(taskResult) {
      let output = taskResult && taskResult.output;
      if (typeof output === "string") {
        try {
          output = JSON.parse(output);
        } catch (e) {
          output = null;
        }
      }
      return output && typeof output === "object" && !Array.isArray(output)
        ? output.error || ""
        : "";
    },
    // translated message of a known failure, a generic one otherwise: the
    // task stderr is for the log, not for the page
    adminErrorMessage(taskResult) {
      const key = "settings.admin_error_" + this.taskErrorCode(taskResult);
      return this.taskErrorCode(taskResult) && this.$te(key)
        ? this.$t(key)
        : this.$t("error.generic_error");
    },
    // NsComboBox does not resolve the label of a value set before its
    // options arrive
    showAdminUserLabel(refName, value) {
      this.$nextTick(() => {
        const combo = this.$refs[refName];
        if (combo && combo.internalUpdateValue && value) {
          combo.internalUpdateValue(value);
        }
      });
    },
  },
};
