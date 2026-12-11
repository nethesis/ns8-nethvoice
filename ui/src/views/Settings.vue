<!--
  Copyright (C) 2024 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <cv-grid fullWidth>
    <cv-row>
      <cv-column class="page-title">
        <h2>{{ $t("settings.title") }}</h2>
      </cv-column>
    </cv-row>
    <cv-row v-if="!isAppConfigured">
      <cv-column>
        <ResumeConfigNotification />
      </cv-column>
    </cv-row>
    <cv-row v-else-if="!isProxyInstalled && !isLoading && !isErrorState">
      <cv-column>
        <NsInlineNotification
          kind="warning"
          :title="$t('settings.proxy_not_installed')"
          :description="$t('settings.proxy_not_installed_description')"
          :showCloseButton="false"
          :actionLabel="$t('settings.go_to_software_center')"
          @action="goToSoftwareCenter"
        />
      </cv-column>
    </cv-row>
    <template v-else>
      <!-- show settings page -->
      <cv-row v-if="error.userDomains">
        <cv-column>
          <NsInlineNotification
            kind="error"
            :title="core.$t('action.list-user-domains')"
            :description="error.userDomains"
            :showCloseButton="false"
          />
        </cv-column>
      </cv-row>
      <cv-row v-if="error.getConfiguration">
        <cv-column>
          <NsInlineNotification
            kind="error"
            :title="$t('action.get-configuration')"
            :description="error.getConfiguration"
            :showCloseButton="false"
          />
        </cv-column>
      </cv-row>
      <cv-row v-if="error.getDefaults">
        <cv-column>
          <NsInlineNotification
            kind="error"
            :title="$t('action.get-defaults')"
            :description="error.getDefaults"
            :showCloseButton="false"
          />
        </cv-column>
      </cv-row>
      <!-- skeleton -->
      <cv-row v-if="isLoading">
        <cv-column>
          <cv-tile light>
            <cv-skeleton-text
              :paragraph="true"
              heading
              :line-count="10"
            ></cv-skeleton-text>
          </cv-tile>
        </cv-column>
      </cv-row>
      <template v-else>
        <!-- settings form -->
        <cv-row>
          <cv-column>
            <cv-tile light>
              <h4 class="mb-4">{{ $t("settings.general") }}</h4>
              <cv-form @submit.prevent="startConfiguration">
                <cv-text-input
                  :label="$t('settings.nethvoice_host')"
                  v-model="nethvoice_host"
                  placeholder="voice.example.com"
                  :disabled="isFormDisabled"
                  :invalid-message="error.nethvoice_host"
                  ref="nethvoice_host"
                />
                <cv-text-input
                  :label="$t('settings.nethcti_ui_host')"
                  v-model="nethcti_ui_host"
                  placeholder="cti.example.com"
                  :disabled="isFormDisabled"
                  :invalid-message="error.nethcti_ui_host"
                  ref="nethcti_ui_host"
                />
                <!-- let's encrypt toggle -->
                <NsToggle
                  value="letsEncrypt"
                  :label="$t('settings.request_le_certificates')"
                  v-model="lets_encrypt"
                  :disabled="isFormDisabled"
                >
                  <template #tooltip>
                    <div class="mg-bottom-sm">
                      {{ $t("settings.request_le_certificates_tooltip") }}
                    </div>
                    <div class="mg-bottom-sm">
                      <cv-link @click="goToCertificates">
                        {{
                          core.$t("apps_lets_encrypt.go_to_tls_certificates")
                        }}
                      </cv-link>
                    </div>
                  </template>
                  <template slot="text-left">{{
                    $t("common.disabled")
                  }}</template>
                  <template slot="text-right">{{
                    $t("common.enabled")
                  }}</template>
                </NsToggle>
                <!-- disabling let's encrypt warning -->
                <NsInlineNotification
                  v-if="
                    isLetsEncryptCurrentlyEnabled &&
                    !lets_encrypt &&
                    instanceStatus
                  "
                  kind="warning"
                  :title="
                    core.$t('apps_lets_encrypt.lets_encrypt_disabled_warning')
                  "
                  :description="
                    core.$t(
                      'apps_lets_encrypt.lets_encrypt_disabled_warning_description',
                      {
                        node: instanceStatus.node_ui_name
                          ? instanceStatus.node_ui_name
                          : instanceStatus.node,
                      }
                    )
                  "
                  :showCloseButton="false"
                />
                <!-- a user domain belongs to one NethVoice instance: the ones
                     of other instances are listed but disabled. NsComboBox
                     has no disabled items, a native select has -->
                <cv-select
                  :label="$t('settings.user_domain')"
                  :disabled="isFormDisabled"
                  :invalid-message="error.user_domain"
                  v-model="user_domain"
                  ref="user_domain"
                >
                  <cv-select-option value="" disabled hidden>{{
                    core.$t("common.choose")
                  }}</cv-select-option>
                  <cv-select-option
                    v-for="domain in domainList"
                    :key="domain.value"
                    :value="domain.value"
                    :disabled="domain.disabled"
                    >{{ domain.label }}</cv-select-option
                  >
                </cv-select>
                <!-- the containers clean up the configuration of the previous
                     account provider at their next start; Save asks for a
                     confirmation that lists the consequences -->
                <NsInlineNotification
                  v-if="showChangeProviderWarning"
                  kind="warning"
                  :title="$t('settings.change_domain_provider_warning_title')"
                  :description="
                    $t('settings.change_domain_provider_warning_description')
                  "
                  :showCloseButton="false"
                />
                <!-- SSO management (saml2/oidc) is shown only when it is enabled
                     for this module via the SSO_AUTH env var -->
                <template v-if="sso_auth">
                  <!-- authentication method: how users prove identity (orthogonal to
                     the account provider above, which is the source of user records) -->
                  <NsComboBox
                    :title="$t('settings.authentication_method')"
                    :options="authMethodList"
                    :auto-highlight="true"
                    :label="core.$t('common.choose')"
                    :disabled="isFormDisabled"
                    :invalid-message="error.authentication_method"
                    v-model="authentication_method"
                    ref="authentication_method"
                    :acceptUserInput="false"
                  >
                    <template slot="tooltip">
                      {{ $t("settings.authentication_method_tooltip") }}
                    </template>
                  </NsComboBox>
                  <template v-if="authentication_method === 'saml2'">
                    <NsInlineNotification
                      kind="info"
                      :title="$t('settings.saml2_info_title')"
                      :description="$t('settings.saml2_info_description')"
                      :showCloseButton="false"
                    />
                    <div
                      v-if="saml2SpMetadataUrl"
                      class="sp-metadata-field mg-bottom-md"
                    >
                      <div class="bx--label">
                        {{ $t("settings.saml2_sp_metadata_url") }}
                      </div>
                      <cv-code-snippet
                        kind="oneline"
                        :copy-feedback="$t('common.copied_to_clipboard')"
                        :feedback-aria-label="$t('common.copy_to_clipboard')"
                        >{{ saml2SpMetadataUrl }}</cv-code-snippet
                      >
                      <div class="bx--form__helper-text">
                        {{ $t("settings.saml2_sp_metadata_url_helper") }}
                      </div>
                    </div>
                    <NsTextInput
                      :label="$t('settings.saml2_idp_metadata_url')"
                      v-model.trim="saml2.idp_metadata_url"
                      placeholder="https://idp.example.com/idp/shibboleth"
                      :disabled="isFormDisabled"
                      :invalid-message="error.saml2_idp_metadata_url"
                      ref="saml2_idp_metadata_url"
                    >
                      <template slot="tooltip">
                        {{ $t("settings.saml2_idp_metadata_url_tooltip") }}
                      </template>
                    </NsTextInput>
                    <NsTextInput
                      :label="$t('settings.saml2_login_button_label')"
                      v-model.trim="saml2.login_button_label"
                      :placeholder="
                        $t('settings.saml2_login_button_label_placeholder')
                      "
                      :disabled="isFormDisabled"
                    />
                    <div class="idp-preview">
                      <div class="bx--label">
                        {{ $t("settings.saml2_login_preview") }}
                      </div>
                      <div class="idp-preview-box">
                        <cv-skeleton-text
                          v-if="loading.getIdpInfo"
                          :paragraph="true"
                          :line-count="2"
                        />
                        <template v-else-if="idpPreview && !error.getIdpInfo">
                          <div class="idp-preview-button">
                            {{
                              saml2.login_button_label ||
                              $t("settings.saml2_default_button_label")
                            }}
                          </div>
                          <div
                            v-if="
                              idpPreview.display_name || idpPreview.logo_url
                            "
                            class="idp-preview-idp"
                          >
                            <img
                              v-if="idpPreview.logo_url"
                              :src="idpPreview.logo_url"
                              alt=""
                            />
                            <span v-if="idpPreview.display_name">{{
                              idpPreview.display_name
                            }}</span>
                          </div>
                        </template>
                        <div v-else class="idp-preview-error">
                          {{ $t("settings.saml2_preview_not_available") }}
                        </div>
                      </div>
                    </div>
                    <NsTextInput
                      :label="$t('settings.saml2_identity_attribute')"
                      v-model.trim="saml2.identity_attribute"
                      placeholder="uid"
                      :disabled="isFormDisabled"
                      :invalid-message="error.saml2_identity_attribute"
                      ref="saml2_identity_attribute"
                    >
                      <template slot="tooltip">
                        {{ $t("settings.saml2_identity_attribute_tooltip") }}
                      </template>
                    </NsTextInput>
                  </template>
                  <template v-if="authentication_method === 'oidc'">
                    <NsInlineNotification
                      kind="info"
                      :title="$t('settings.oidc_info_title')"
                      :description="$t('settings.oidc_info_description')"
                      :showCloseButton="false"
                    />
                    <div
                      v-if="oidcRedirectUri"
                      class="sp-metadata-field mg-bottom-md"
                    >
                      <div class="bx--label">
                        {{ $t("settings.oidc_redirect_uri") }}
                      </div>
                      <cv-code-snippet
                        kind="oneline"
                        :copy-feedback="$t('common.copied_to_clipboard')"
                        :feedback-aria-label="$t('common.copy_to_clipboard')"
                        >{{ oidcRedirectUri }}</cv-code-snippet
                      >
                      <div class="bx--form__helper-text">
                        {{ $t("settings.oidc_redirect_uri_helper") }}
                      </div>
                    </div>
                    <NsTextInput
                      :label="$t('settings.oidc_issuer_url')"
                      v-model.trim="oidc.issuer_url"
                      placeholder="https://idp.example.com"
                      :disabled="isFormDisabled"
                      :invalid-message="error.oidc_issuer_url"
                      ref="oidc_issuer_url"
                    >
                      <template slot="tooltip">
                        {{ $t("settings.oidc_issuer_url_tooltip") }}
                      </template>
                    </NsTextInput>
                    <NsTextInput
                      :label="$t('settings.oidc_client_id')"
                      v-model.trim="oidc.client_id"
                      :disabled="isFormDisabled"
                      :invalid-message="error.oidc_client_id"
                      ref="oidc_client_id"
                    >
                      <template slot="tooltip">
                        {{ $t("settings.oidc_client_id_tooltip") }}
                      </template>
                    </NsTextInput>
                    <cv-text-input
                      :label="$t('settings.oidc_client_secret')"
                      type="password"
                      :password-visible="false"
                      v-model.trim="oidc.client_secret"
                      :helper-text="$t('settings.oidc_client_secret_helper')"
                      :invalid-message="error.oidc_client_secret"
                      :disabled="isFormDisabled"
                      ref="oidc_client_secret"
                    />
                    <NsTextInput
                      :label="$t('settings.oidc_idp_name')"
                      v-model.trim="oidc.idp_name"
                      :placeholder="$t('settings.oidc_idp_name_placeholder')"
                      :disabled="isFormDisabled"
                    />
                    <NsTextInput
                      :label="$t('settings.saml2_login_button_label')"
                      v-model.trim="oidc.login_button_label"
                      :placeholder="
                        $t('settings.saml2_login_button_label_placeholder')
                      "
                      :disabled="isFormDisabled"
                    />
                    <div class="idp-preview">
                      <div class="bx--label">
                        {{ $t("settings.saml2_login_preview") }}
                      </div>
                      <div class="idp-preview-box">
                        <div class="idp-preview-button">
                          {{
                            oidc.login_button_label ||
                            $t("settings.saml2_default_button_label")
                          }}
                        </div>
                        <div v-if="oidc.idp_name" class="idp-preview-idp">
                          <span>{{ oidc.idp_name }}</span>
                        </div>
                      </div>
                    </div>
                  </template>
                </template>
                <NsComboBox
                  v-model.trim="timezone"
                  :autoFilter="true"
                  :autoHighlight="true"
                  :title="$t('settings.timezone')"
                  :label="$t('settings.timezone_placeholder')"
                  :options="timezoneList"
                  :userInputLabel="core.$t('common.user_input_l')"
                  :acceptUserInput="false"
                  :showItemType="true"
                  :invalid-message="$t(error.timezone)"
                  :disabled="isFormDisabled"
                  tooltipAlignment="start"
                  tooltipDirection="top"
                  ref="timezone"
                >
                  <template slot="tooltip">
                    {{ $t("settings.timezone_tooltip") }}
                  </template>
                </NsComboBox>
                <NsTextInput
                  :label="$t('settings.reports_international_prefix')"
                  v-model="reports_international_prefix"
                  placeholder="+39"
                  :disabled="isFormDisabled"
                  :invalid-message="error.reports_international_prefix"
                >
                  <template slot="tooltip">
                    {{ $t("settings.reports_international_prefix_tooltip") }}
                  </template>
                </NsTextInput>
                <NsInlineNotification
                  v-if="validationErrorDetails.length"
                  kind="error"
                  :title="
                    core.$t('apps_lets_encrypt.cannot_obtain_certificate')
                  "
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
                <NsInlineNotification
                  v-if="error.configureModule"
                  kind="error"
                  :title="$t('action.configure-module')"
                  :description="error.configureModule"
                  :showCloseButton="false"
                />
                <NsButton
                  kind="primary"
                  :icon="Save20"
                  :loading="loading.configureModule"
                  :disabled="isFormDisabled || isErrorState"
                >
                  {{ $t("common.save") }}
                </NsButton>
              </cv-form>
            </cv-tile>
          </cv-column>
        </cv-row>
        <!-- administration access: the new interface (/pbx) with its
             administrator, and the previous one with the local admin user -->
        <cv-row>
          <cv-column>
            <cv-tile light>
              <h4 class="mb-4">{{ $t("settings.admin_access_title") }}</h4>
              <NsInlineNotification
                v-if="!isAdminAccessAvailable"
                kind="info"
                :title="$t('settings.admin_access_not_configured_title')"
                :description="
                  $t('settings.admin_access_not_configured_description')
                "
                :showCloseButton="false"
              />
              <NsTabs
                v-else
                class="admin-access-tabs"
                :aria-label="$t('settings.admin_access_title')"
              >
                <cv-tab
                  id="admin-access-new-interface"
                  :label="$t('settings.new_interface_tab')"
                  selected
                >
                  <p class="mg-bottom-md admin-access-text">
                    {{ $t("settings.new_interface_description") }}
                  </p>
                  <div class="mg-bottom-md">
                    <div class="bx--label">
                      {{ $t("settings.interface_address") }}
                    </div>
                    <div>
                      <cv-link
                        v-if="
                          currentAdminUser &&
                          !isAdminUserPending &&
                          !isFreepbxStopped
                        "
                        :href="newInterfaceUrl"
                        target="_blank"
                        rel="noopener noreferrer"
                        >{{ newInterfaceUrl }}</cv-link
                      >
                      <span v-else>{{ newInterfaceUrl }}</span>
                    </div>
                  </div>
                  <!-- the administrator is saved, FreePBX applies it at its
                       restart (when there are no active calls) -->
                  <NsInlineNotification
                    v-if="isAdminUserPending"
                    kind="warning"
                    :title="$t('settings.admin_user_pending_title')"
                    :description="$t('settings.admin_user_pending_description')"
                    :showCloseButton="false"
                  />
                  <!-- stopped: nothing restarts it, nothing to wait for -->
                  <NsInlineNotification
                    v-else-if="isFreepbxStopped"
                    kind="warning"
                    :title="$t('settings.freepbx_stopped_title')"
                    :description="$t('settings.freepbx_stopped_description')"
                    :showCloseButton="false"
                  />
                  <NsInlineNotification
                    v-if="!currentAdminUser"
                    kind="info"
                    :title="$t('settings.admin_user_not_set_title')"
                    :description="$t('settings.admin_user_not_set_description')"
                    :showCloseButton="false"
                  />
                  <cv-form @submit.prevent="setAdminUser">
                    <NsInlineNotification
                      v-if="error.domainUsers"
                      kind="error"
                      :title="$t('action.list-domain-users')"
                      :description="error.domainUsers"
                      :actionLabel="$t('settings.retry')"
                      @action="listDomainUsers(currentUserDomain)"
                      :showCloseButton="false"
                    />
                    <!-- users of the saved account provider: a new one selected
                         in the general settings clears the administrator -->
                    <NsComboBox
                      :key="
                        'admin-user-' +
                        currentUserDomain +
                        '-' +
                        adminUserComboKey
                      "
                      v-model="admin_user"
                      :title="$t('settings.admin_user')"
                      :label="
                        loading.domainUsers
                          ? $t('settings.admin_user_loading')
                          : $t('settings.admin_user_placeholder')
                      "
                      :options="domainUsers"
                      :autoFilter="true"
                      :autoHighlight="true"
                      :acceptUserInput="false"
                      :disabled="isAdminAccessDisabled || loading.domainUsers"
                      :invalid-message="error.admin_user"
                      class="admin-access-text"
                      ref="admin_user"
                    />
                    <NsInlineNotification
                      v-if="error.setAdminUser"
                      kind="error"
                      :title="$t('action.set-admin-user')"
                      :description="error.setAdminUser"
                      :showCloseButton="false"
                    />
                    <NsButton
                      kind="primary"
                      :icon="Save20"
                      :loading="loading.setAdminUser"
                      :disabled="
                        isAdminAccessDisabled ||
                        loading.domainUsers ||
                        !admin_user ||
                        admin_user === currentAdminUser
                      "
                    >
                      {{ $t("settings.save_admin_user") }}
                    </NsButton>
                  </cv-form>
                  <template v-if="currentAdminUser">
                    <h5 class="mb-4 subsection-title">
                      {{ $t("settings.admin_two_factor_title") }}
                    </h5>
                    <p class="mg-bottom-md admin-access-text">
                      {{
                        $t("settings.admin_two_factor_description", {
                          user: currentAdminUser,
                        })
                      }}
                    </p>
                    <NsInlineNotification
                      v-if="resetTwoFactorDoneFor === currentAdminUser"
                      kind="success"
                      :title="$t('settings.reset_two_factor_done_title')"
                      :description="
                        $t('settings.reset_two_factor_done_description', {
                          user: currentAdminUser,
                        })
                      "
                      :showCloseButton="false"
                    />
                    <NsInlineNotification
                      v-if="error.resetAdminTwoFactor"
                      kind="error"
                      :title="$t('action.reset-admin-two-factor')"
                      :description="error.resetAdminTwoFactor"
                      :showCloseButton="false"
                    />
                    <NsButton
                      kind="danger--ghost"
                      :icon="Reset20"
                      :loading="loading.resetAdminTwoFactor"
                      :disabled="
                        isAdminAccessDisabled ||
                        loading.resetAdminTwoFactor ||
                        isAdminUserPending ||
                        isFreepbxStopped
                      "
                      @click="showResetTwoFactorModal"
                    >
                      {{ $t("settings.reset_two_factor") }}
                    </NsButton>
                  </template>
                </cv-tab>
                <cv-tab
                  id="admin-access-previous-interface"
                  :label="$t('settings.previous_interface_tab')"
                >
                  <p class="mg-bottom-md admin-access-text">
                    {{ $t("settings.previous_interface_description") }}
                  </p>
                  <div class="mg-bottom-md">
                    <div class="bx--label">
                      {{ $t("settings.interface_address") }}
                    </div>
                    <div>
                      <cv-link
                        :href="previousInterfaceUrl"
                        target="_blank"
                        rel="noopener noreferrer"
                        >{{ previousInterfaceUrl }}</cv-link
                      >
                    </div>
                  </div>
                  <cv-form @submit.prevent="changeAdminPassword">
                    <NsPasswordInput
                      :newPasswordLabel="$t('settings.new_admin_password')"
                      :confirmPasswordLabel="
                        $t('settings.confirm_new_admin_password')
                      "
                      v-model="nethvoice_admin_password"
                      @passwordValidation="onPasswordValidation"
                      :newPasswordInvalidMessage="
                        $t(error.nethvoice_admin_password)
                      "
                      :confirmPasswordInvalidMessage="$t(error.confirmPassword)"
                      :passwordHideLabel="core.$t('password.hide_password')"
                      :passwordShowLabel="core.$t('password.show_password')"
                      :lengthLabel="core.$t('password.long_enough')"
                      :lowercaseLabel="core.$t('password.lowercase_letter')"
                      :uppercaseLabel="core.$t('password.uppercase_letter')"
                      :numberLabel="core.$t('password.number')"
                      :symbolLabel="core.$t('password.symbol')"
                      :equalLabel="core.$t('password.equal')"
                      :focus="focusPasswordField"
                      :clearConfirmPasswordCommand="clearConfirmPasswordCommand"
                      :disabled="isFormDisabled"
                    />
                    <NsInlineNotification
                      v-if="error.setAdminPassword"
                      kind="error"
                      :title="$t('action.set-nethvoice-admin-password')"
                      :description="error.setAdminPassword"
                      :showCloseButton="false"
                    />
                    <NsButton
                      kind="secondary"
                      :icon="Password20"
                      :loading="loading.setAdminPassword"
                      :disabled="isFormDisabled || isErrorState"
                    >
                      {{ $t("settings.change_password") }}
                    </NsButton>
                  </cv-form>
                </cv-tab>
              </NsTabs>
            </cv-tile>
          </cv-column>
        </cv-row>
        <!-- built-in alerts -->
        <cv-row>
          <cv-column>
            <cv-tile light>
              <h4 class="mb-4">{{ $t("settings.alerts_title") }}</h4>
              <cv-form @submit.prevent="setAlerts">
                <NsToggle
                  value="alertsEnabled"
                  :label="$t('settings.alerts_enabled')"
                  v-model="alerts_enabled"
                  :disabled="isFormDisabled"
                >
                  <template #tooltip>
                    <div class="mg-bottom-sm">
                      {{ $t("settings.alerts_description") }}
                    </div>
                    <ul class="alerts-list mg-bottom-sm">
                      <li>
                        <code>ServiceDown</code>:
                        {{ $t("settings.alerts_service_down") }}
                      </li>
                      <li>
                        <code>NethVoiceTrunkUnreachable</code>:
                        {{ $t("settings.alerts_trunk_unreachable") }}
                      </li>
                      <li>
                        <code>NethVoiceTrunkNotMonitored</code>:
                        {{ $t("settings.alerts_trunk_not_monitored") }}
                      </li>
                      <li>
                        <code>NethVoiceDnsFailure</code>:
                        {{ $t("settings.alerts_dns_failure") }}
                      </li>
                      <li>
                        <code>NethVoiceDnsSlow</code>:
                        {{ $t("settings.alerts_dns_slow") }}
                      </li>
                      <li>
                        <code>NethVoiceAIKeyInvalid</code>:
                        {{ $t("settings.alerts_ai_key") }}
                      </li>
                      <li>
                        <code>NethVoiceAICreditExhausted</code>:
                        {{ $t("settings.alerts_ai_credit") }}
                      </li>
                    </ul>
                    <div>{{ $t("settings.alerts_where") }}</div>
                  </template>
                  <template slot="text-left">{{
                    $t("common.disabled")
                  }}</template>
                  <template slot="text-right">{{
                    $t("common.enabled")
                  }}</template>
                </NsToggle>
                <NsInlineNotification
                  v-if="error.setAlerts"
                  kind="error"
                  :title="$t('action.set-alerts')"
                  :description="error.setAlerts"
                  :showCloseButton="false"
                />
                <NsButton
                  kind="primary"
                  :icon="Save20"
                  :loading="loading.setAlerts"
                  :disabled="isFormDisabled || isErrorState"
                >
                  {{ $t("common.save") }}
                </NsButton>
              </cv-form>
            </cv-tile>
          </cv-column>
        </cv-row>
      </template>
    </template>
    <NsModal
      v-if="core && isAppConfigured"
      kind="danger"
      size="default"
      :visible="isResetTwoFactorModalShown"
      :isLoading="loading.resetAdminTwoFactor"
      :primary-button-disabled="loading.resetAdminTwoFactor"
      @modal-hidden="isResetTwoFactorModalShown = false"
      @primary-click="resetAdminTwoFactor"
    >
      <template slot="title">{{ $t("settings.reset_two_factor") }}</template>
      <template slot="content">
        <p>
          {{
            $t("settings.reset_two_factor_confirm", { user: currentAdminUser })
          }}
        </p>
      </template>
      <template slot="secondary-button">{{
        core.$t("common.cancel")
      }}</template>
      <template slot="primary-button">{{
        $t("settings.reset_two_factor")
      }}</template>
    </NsModal>
    <!-- the only destructive save: a new account provider deletes the
         extensions (freepbx/configure_users.php) -->
    <NsDangerDeleteModal
      v-if="core && isAppConfigured"
      :isShown="isChangeDomainModalShown"
      :name="instanceName"
      :title="$t('settings.change_domain_provider_modal_title')"
      :warning="core.$t('common.please_read_carefully')"
      :typeToConfirm="
        $t('settings.change_domain_provider_type_to_confirm', {
          name: instanceName,
        })
      "
      :cancelLabel="core.$t('common.cancel')"
      :deleteLabel="$t('settings.change_domain_provider_confirm')"
      @hide="isChangeDomainModalShown = false"
      @confirmDelete="confirmChangeDomain"
    >
      <template slot="description">
        <!-- domain names keep their hyphens on one line -->
        <i18n path="settings.change_domain_provider_modal_description" tag="p">
          <template v-slot:domain>
            <span class="domain-name">{{ user_domain }}</span>
          </template>
          <template v-slot:current>
            <span class="domain-name">{{ currentUserDomain }}</span>
          </template>
        </i18n>
        <ul class="consequences-list">
          <li>{{ $t("settings.change_domain_provider_extensions") }}</li>
          <li>{{ $t("settings.change_domain_provider_voicemail") }}</li>
          <li>{{ $t("settings.change_domain_provider_groups") }}</li>
          <li>{{ $t("settings.change_domain_provider_destinations") }}</li>
          <li>{{ $t("settings.change_domain_provider_main_extension") }}</li>
          <li>{{ $t("settings.change_domain_provider_admin_grants") }}</li>
          <li v-if="currentAdminUser">
            {{
              $t("settings.change_domain_provider_admin_user", {
                user: currentAdminUser,
              })
            }}
          </li>
        </ul>
      </template>
    </NsDangerDeleteModal>
  </cv-grid>
</template>

<script>
import to from "await-to-js";
import { mapState, mapActions } from "vuex";
import {
  QueryParamService,
  UtilService,
  TaskService,
  IconService,
  PageTitleService,
} from "@nethserver/ns8-ui-lib";
import ResumeConfigNotification from "@/components/first-configuration/ResumeConfigNotification.vue";
import DomainUsersService from "@/mixins/domainUsers";
import { userDomainLabel } from "@/lib/userDomains";

export default {
  name: "Settings",
  components: { ResumeConfigNotification },
  mixins: [
    TaskService,
    IconService,
    UtilService,
    QueryParamService,
    PageTitleService,
    DomainUsersService,
  ],
  pageTitle() {
    return this.$t("settings.title") + " - " + this.appName;
  },
  data() {
    return {
      q: {
        page: "settings",
      },
      urlCheckInterval: null,
      validationErrorDetails: [],
      nethvoice_host: "",
      nethvoice_admin_password: "",
      nethcti_ui_host: "",
      lets_encrypt: false,
      isLetsEncryptCurrentlyEnabled: false,
      user_domain: "",
      currentUserDomain: "",
      // saved host name, for the addresses of the administration interfaces
      currentNethvoiceHost: "",
      // NethVoice administrator (username of a user of the saved user domain),
      // saved with set-admin-user
      admin_user: "",
      currentAdminUser: "",
      // the running FreePBX has currentAdminUser (get-configuration): false
      // while the restart that applies it is pending
      adminUserApplied: true,
      // the freepbx service runs, also while it restarts (get-configuration)
      freepbxRunning: true,
      adminUserPollTimer: null,
      // appNavigation (ns8-ui-lib) was seen at least once
      isAppNavigationSeen: false,
      // changed to recreate the administrator combobox, which keeps the label
      // of its previous value in the filter text
      adminUserComboKey: 0,
      isResetTwoFactorModalShown: false,
      isChangeDomainModalShown: false,
      // the administrator whose two-factor authentication was just reset
      resetTwoFactorDoneFor: "",
      domainUsers: [],
      authentication_method: "password",
      saml2: {
        idp_metadata_url: "",
        identity_attribute: "uid",
        login_button_label: "",
      },
      oidc: {
        issuer_url: "",
        client_id: "",
        client_secret: "",
        idp_name: "",
        login_button_label: "",
      },
      // SSO (saml2/oidc) management is hidden unless enabled via the SSO_AUTH env
      sso_auth: false,
      // built-in alerts, see the set-alerts action
      alerts_enabled: false,
      // saved value, restored on the switch when set-alerts fails
      alerts_enabled_saved: false,
      authMethodList: [],
      reports_international_prefix: "+39",
      timezone: "",
      isProxyInstalled: false,
      subscription_systemid: "",
      passwordValidation: null,
      focusPasswordField: { element: "" },
      clearConfirmPasswordCommand: 0,
      idpPreview: undefined,
      idpPreviewTimer: null,
      loading: {
        getConfiguration: false,
        getIdpInfo: false,
        configureModule: false,
        userDomains: false,
        domainUsers: false,
        getDefaults: false,
        setAdminPassword: false,
        setAdminUser: false,
        resetAdminTwoFactor: false,
        checkAdminUserApplied: false,
        setAlerts: false,
        getStatus: false,
      },
      // user domains from list-user-domains
      userDomains: [],
      // domain -> other NethVoice instances using it (get-configuration)
      userDomainsInUse: {},
      timezoneList: [],
      error: {
        getConfiguration: "",
        getIdpInfo: "",
        configureModule: "",
        userDomains: "",
        domainUsers: "",
        admin_user: "",
        getDefaults: "",
        setAdminPassword: "",
        setAdminUser: "",
        resetAdminTwoFactor: "",
        setAlerts: "",
        getStatus: "",
        nethvoice_host: "",
        nethvoice_admin_password: "",
        nethcti_ui_host: "",
        lets_encrypt: "",
        user_domain: "",
        authentication_method: "",
        saml2_idp_metadata_url: "",
        saml2_identity_attribute: "",
        oidc_issuer_url: "",
        oidc_client_id: "",
        oidc_client_secret: "",
        reports_international_prefix: "",
        timezone: "",
      },
    };
  },
  watch: {
    // the administrator is chosen among the users of the saved account
    // provider: a new one is applied by the general settings first
    currentUserDomain(domain) {
      this.listDomainUsers(domain);
    },
    // re-read the configuration every 30 seconds until FreePBX applies the
    // administrator
    isAdminUserPending: {
      immediate: true,
      handler(pending) {
        clearInterval(this.adminUserPollTimer);
        this.adminUserPollTimer = null;
        if (pending) {
          this.adminUserPollTimer = setInterval(
            this.checkAdminUserApplied,
            30000
          );
        }
      },
    },
    "saml2.idp_metadata_url"() {
      clearTimeout(this.idpPreviewTimer);
      this.idpPreview = undefined;
      this.error.getIdpInfo = "";
      if (this.saml2.idp_metadata_url.startsWith("https://")) {
        this.idpPreviewTimer = setTimeout(this.getIdpInfo, 800);
      }
    },
    isLoading(loading, wasLoading) {
      // NsComboBox shows the raw value at mount and never resolves the label
      // when options arrive later (its labels differ from the ids); once the
      // form is rendered with the options ready, ask it to resolve the label
      // for the current value.
      if (wasLoading && !loading && this.authentication_method) {
        this.$nextTick(() => {
          const combo = this.$refs.authentication_method;
          if (combo && combo.internalUpdateValue) {
            combo.internalUpdateValue(this.authentication_method);
          }
        });
      }
    },
  },
  computed: {
    ...mapState([
      "instanceName",
      "core",
      "appName",
      "isAppConfigured",
      "isShownFirstConfigurationModal",
      "instanceStatus",
    ]),
    saml2SpMetadataUrl() {
      return this.nethcti_ui_host
        ? "https://" + this.nethcti_ui_host + "/Shibboleth.sso/Metadata"
        : "";
    },
    oidcRedirectUri() {
      return this.nethcti_ui_host
        ? "https://" + this.nethcti_ui_host + "/oauth2/callback"
        : "";
    },
    isFormDisabled() {
      return (
        this.loading.getConfiguration ||
        this.loading.configureModule ||
        this.loading.userDomains ||
        this.loading.getDefaults ||
        this.loading.setAdminPassword ||
        this.loading.setAlerts
      );
    },
    isLoading() {
      return (
        this.loading.getConfiguration ||
        this.loading.userDomains ||
        this.loading.getDefaults
      );
    },
    isSubscriptionValid() {
      return (
        this.subscription_systemid && this.subscription_systemid.trim() !== ""
      );
    },
    isErrorState() {
      return !!(
        this.error.getConfiguration ||
        this.error.configureModule ||
        this.error.userDomains ||
        this.error.getDefaults ||
        this.error.setAdminPassword
      );
    },
    // the administration access needs a configured host and user domain
    isAdminAccessAvailable() {
      return !!(this.currentNethvoiceHost && this.currentUserDomain);
    },
    // the administrator is saved, the running FreePBX applies it at its
    // restart (admin_user_applied is false also when FreePBX is stopped)
    isAdminUserPending() {
      return (
        !!this.currentAdminUser && !this.adminUserApplied && this.freepbxRunning
      );
    },
    isFreepbxStopped() {
      return !this.freepbxRunning;
    },
    isAdminAccessDisabled() {
      return (
        this.isFormDisabled ||
        this.loading.setAdminUser ||
        this.loading.resetAdminTwoFactor
      );
    },
    newInterfaceUrl() {
      return "https://" + this.currentNethvoiceHost + "/pbx";
    },
    previousInterfaceUrl() {
      return "https://" + this.currentNethvoiceHost + "/";
    },
    // every user domain; those of other NethVoice instances are disabled and
    // name them, except the current one (two instances may share it on a
    // development machine, or after a clone or a restore)
    domainList() {
      return this.userDomains.map((domain) => {
        const instances =
          domain.value !== this.currentUserDomain &&
          this.userDomainsInUse[domain.value];
        if (!instances || !instances.length) {
          return { ...domain, disabled: false };
        }
        return {
          ...domain,
          disabled: true,
          label: this.$t("settings.user_domain_used_by_option", {
            domain: domain.label,
            instances: instances.join(", "),
          }),
        };
      });
    },
    showChangeProviderWarning() {
      return (
        this.currentUserDomain && this.user_domain !== this.currentUserDomain
      );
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
    this.loadConfig();

    if (!this.instanceStatus) {
      // retrieve installation node, needed for traefik certificate warning
      this.getStatus();
    }

    // register to events
    this.$root.$on("reloadConfig", this.loadConfig);
    this.$root.$on("appNavigation", this.onAppNavigation);
  },
  beforeDestroy() {
    // remove only the specific event listener registered by this component
    this.$root.$off("reloadConfig", this.loadConfig);
    this.$root.$off("appNavigation", this.onAppNavigation);
    clearInterval(this.adminUserPollTimer);
  },
  methods: {
    ...mapActions(["setInstanceStatusInStore"]),
    loadConfig() {
      this.getUserDomains();
      this.getDefaults();
    },
    // The core keeps the page of the app while another page of the core
    // (e.g. Domains and users) is shown: coming back to it by the address
    // does not create it again. ns8-ui-lib emits appNavigation at every
    // change of the address (the first one when the page opens, already
    // loaded by created()): reload the account providers and the instances
    // that use them.
    onAppNavigation(instance, page) {
      if (page !== this.q.page) {
        return;
      }
      if (!this.isAppNavigationSeen) {
        this.isAppNavigationSeen = true;
        return;
      }
      if (!this.isLoading) {
        this.loadConfig();
      }
    },
    async getIdpInfo() {
      this.loading.getIdpInfo = true;
      this.error.getIdpInfo = "";
      const taskAction = "get-idp-info";
      const eventId = this.getUuid();

      this.core.$root.$once(`${taskAction}-aborted-${eventId}`, () => {
        this.loading.getIdpInfo = false;
        this.error.getIdpInfo = "unreachable";
      });

      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        (taskContext, taskResult) => {
          this.loading.getIdpInfo = false;
          this.idpPreview = taskResult.output;
        }
      );

      const res = await to(
        this.createModuleTaskForApp(this.instanceName, {
          action: taskAction,
          data: {
            url: this.saml2.idp_metadata_url,
          },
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
        this.loading.getIdpInfo = false;
        this.error.getIdpInfo = "unreachable";
      }
    },
    async getConfiguration() {
      this.loading.getConfiguration = true;
      this.error.getConfiguration = "";
      const taskAction = "get-configuration";
      const eventId = this.getUuid();

      // register to task error
      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.getConfigurationAborted
      );

      // register to task completion
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.getConfigurationCompleted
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
        this.error.getConfiguration = this.getErrorMessage(err);
        this.loading.getConfiguration = false;
        return;
      }
    },
    getConfigurationAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.getConfiguration = this.$t("error.generic_error");
      this.loading.getConfiguration = false;
    },
    getConfigurationCompleted(taskContext, taskResult) {
      this.loading.getConfiguration = false;
      const config = taskResult.output;

      this.subscription_systemid = config.subscription_systemid || "";

      this.nethvoice_host = config.nethvoice_host;
      this.currentNethvoiceHost = config.nethvoice_host || "";
      this.nethcti_ui_host = config.nethcti_ui_host;
      this.nethvoice_admin_password = "";
      this.lets_encrypt = config.lets_encrypt;
      this.isLetsEncryptCurrentlyEnabled = config.lets_encrypt;

      this.userDomainsInUse = config.user_domains_in_use || {};
      this.currentAdminUser = config.admin_user || "";
      // older modules do not return it: nothing is pending
      this.adminUserApplied = config.admin_user_applied !== false;
      this.freepbxRunning = config.freepbx_running !== false;
      if (this.admin_user !== this.currentAdminUser) {
        // NsComboBox keeps the label of the previous value as filter text
        this.adminUserComboKey++;
        this.admin_user = this.currentAdminUser;
        this.showAdminUserLabel("admin_user", this.admin_user);
      }
      this.error.admin_user = "";
      const isSameUserDomain = this.currentUserDomain === config.user_domain;
      this.currentUserDomain = config.user_domain;
      this.user_domain = config.user_domain;
      // the watcher lists the users of a new domain; a failed list of the
      // same domain is retried by reloadConfig
      if (isSameUserDomain && this.error.domainUsers) {
        this.listDomainUsers(this.currentUserDomain);
      }

      this.sso_auth = !!config.sso_auth;
      this.alerts_enabled = !!config.alerts_enabled;
      this.alerts_enabled_saved = this.alerts_enabled;
      this.authentication_method = config.authentication_method || "password";
      if (config.saml2) {
        this.saml2 = {
          idp_metadata_url: config.saml2.idp_metadata_url || "",
          identity_attribute: config.saml2.identity_attribute || "uid",
          login_button_label: config.saml2.login_button_label || "",
        };
      }
      if (config.oidc) {
        this.oidc = {
          issuer_url: config.oidc.issuer_url || "",
          client_id: config.oidc.client_id || "",
          client_secret: config.oidc.client_secret || "",
          idp_name: config.oidc.idp_name || "",
          login_button_label: config.oidc.login_button_label || "",
        };
      }

      if (config.reports_international_prefix !== "") {
        this.reports_international_prefix = config.reports_international_prefix;
      }
      this.timezone = config.timezone;

      if (this.isAppConfigured) {
        this.focusElement("nethvoice_host");
      }
    },
    validateConfigureModule() {
      this.nethvoice_host = this.nethvoice_host.toLowerCase();
      this.nethcti_ui_host = this.nethcti_ui_host.toLowerCase();
      this.clearErrors();
      this.validationErrorDetails = [];
      let isValidationOk = true;

      if (!this.nethvoice_host) {
        this.error.nethvoice_host = this.$t("error.required");
        isValidationOk = false;
      }

      if (!this.nethcti_ui_host) {
        this.error.nethcti_ui_host = this.$t("error.required");
        isValidationOk = false;
      }

      if (!this.user_domain) {
        this.error.user_domain = this.$t("error.required");
        isValidationOk = false;
      }

      if (!this.timezone) {
        this.error.timezone = this.$t("error.required");
        isValidationOk = false;
      }

      const reportsPrefixRegex = /^(00\d{1,4}|\+\d{1,4})$/;
      if (!reportsPrefixRegex.test(this.reports_international_prefix)) {
        this.error.reports_international_prefix = this.$t(
          "error.reports_prefix_invalid"
        );
        isValidationOk = false;
      }

      // SAML2 SSO requires the IdP metadata and the identity attribute
      if (this.sso_auth && this.authentication_method === "saml2") {
        if (!this.saml2.idp_metadata_url) {
          this.error.saml2_idp_metadata_url = this.$t("error.required");
          isValidationOk = false;
        }
        if (!this.saml2.identity_attribute) {
          this.error.saml2_identity_attribute = this.$t("error.required");
          isValidationOk = false;
        }
      }

      if (this.sso_auth && this.authentication_method === "oidc") {
        if (!this.oidc.issuer_url) {
          this.error.oidc_issuer_url = this.$t("error.required");
          isValidationOk = false;
        }
        if (!this.oidc.client_id) {
          this.error.oidc_client_id = this.$t("error.required");
          isValidationOk = false;
        }
        if (!this.oidc.client_secret) {
          this.error.oidc_client_secret = this.$t("error.required");
          isValidationOk = false;
        }
      }

      if (
        this.nethvoice_host === this.nethcti_ui_host &&
        this.nethvoice_host !== ""
      ) {
        this.error.nethvoice_host = this.$t("error.same_host");
        this.error.nethcti_ui_host = this.$t("error.same_host");
        isValidationOk = false;
      }
      return isValidationOk;
    },
    configureModuleValidationFailed(validationErrors) {
      this.loading.configureModule = false;

      for (const validationError of validationErrors) {
        if (validationError.details) {
          // show inline error notification with details
          this.validationErrorDetails = validationError.details
            .split("\n")
            .filter((detail) => detail.trim() !== "");
        } else {
          const param = validationError.parameter;

          // set i18n error message
          this.error[param] = this.userDomainErrorMessage(validationError);
        }
      }
    },
    userDomainErrorMessage(validationError) {
      const instances =
        validationError.error === "user_domain_in_use" &&
        this.userDomainsInUse[validationError.value];
      if (instances && instances.length) {
        // name the instances using the domain, when known
        return this.$t("settings.user_domain_in_use_by", {
          instances: instances.join(", "),
        });
      }
      return this.$t("settings." + validationError.error);
    },
    startConfiguration() {
      const isValidationOk = this.validateConfigureModule();
      if (!isValidationOk) {
        return;
      }
      if (this.showChangeProviderWarning) {
        // a new account provider deletes the extensions: confirm first
        this.isChangeDomainModalShown = true;
        return;
      }
      this.configureModule();
    },
    confirmChangeDomain() {
      this.isChangeDomainModalShown = false;
      this.configureModule();
    },
    async configureModule() {
      this.loading.configureModule = true;
      const taskAction = "configure-module";
      const eventId = this.getUuid();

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

      // register to task completion
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.configureModuleCompleted
      );

      const data = {
        nethvoice_host: this.nethvoice_host,
        nethcti_ui_host: this.nethcti_ui_host,
        lets_encrypt: this.lets_encrypt,
        user_domain: this.user_domain,
        reports_international_prefix: this.reports_international_prefix,
        timezone: this.timezone,
      };
      // SSO settings are sent only when the feature is enabled: with SSO off the
      // saml2/oidc payload is omitted entirely, not sent empty
      if (this.sso_auth) {
        data.authentication_method = this.authentication_method;
        data.saml2 = this.saml2;
        data.oidc = {
          issuer_url: this.oidc.issuer_url,
          client_id: this.oidc.client_id,
          client_secret: this.oidc.client_secret,
          idp_name: this.oidc.idp_name,
          login_button_label: this.oidc.login_button_label,
        };
      }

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
    async setAlerts() {
      this.loading.setAlerts = true;
      this.error.setAlerts = "";
      const taskAction = "set-alerts";
      const eventId = this.getUuid();

      // register to task error
      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.setAlertsAborted
      );

      // register to task completion
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.setAlertsCompleted
      );

      const res = await to(
        this.createModuleTaskForApp(this.instanceName, {
          action: taskAction,
          data: {
            alerts_enabled: this.alerts_enabled,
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
        this.error.setAlerts = this.getErrorMessage(err);
        this.alerts_enabled = this.alerts_enabled_saved;
        this.loading.setAlerts = false;
        return;
      }
    },
    setAlertsAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.setAlerts = this.$t("error.generic_error");
      this.alerts_enabled = this.alerts_enabled_saved;
      this.loading.setAlerts = false;
    },
    setAlertsCompleted() {
      this.alerts_enabled_saved = this.alerts_enabled;
      this.loading.setAlerts = false;
    },
    configureModuleAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      // the previous administrator could not be revoked, or a generic error
      this.error.configureModule = this.adminErrorMessage(taskResult);
      this.loading.configureModule = false;
    },
    configureModuleCompleted() {
      this.loading.configureModule = false;

      // reload configuration
      this.getConfiguration();
    },
    async getUserDomains() {
      this.loading.userDomains = true;
      this.error.userDomains = "";

      const taskAction = "list-user-domains";
      const eventId = this.getUuid();

      // register to task error
      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.getUserDomainsAborted
      );

      // register to task completion
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.getUserDomainsCompleted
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
        this.error.userDomains = this.getErrorMessage(err);
        this.loading.userDomains = false;
        return;
      }
    },
    getUserDomainsAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.userDomains = this.$t("error.generic_error");
      this.loading.userDomains = false;
    },
    getUserDomainsCompleted(taskContext, taskResult) {
      this.userDomains = [];
      for (var d in taskResult.output.domains) {
        var domain = taskResult.output.domains[d];

        this.userDomains.push({
          name: domain.name,
          // same label as the first configuration wizard
          label: userDomainLabel(domain, (key) => this.$t(key)),
          value: domain.name,
          location: domain.location,
        });
      }
      this.loading.userDomains = false;
      this.getConfiguration();
    },
    async listDomainUsers(domain) {
      this.domainUsers = [];
      this.error.domainUsers = "";
      if (!domain) {
        this.loading.domainUsers = false;
        return;
      }
      this.loading.domainUsers = true;
      const [err, options] = await to(this.listAdminUserOptions(domain));

      // ignore the answer for a domain that is no longer the saved one
      if (domain !== this.currentUserDomain) {
        return;
      }
      this.loading.domainUsers = false;
      if (err) {
        this.error.domainUsers = err.message;
        return;
      }
      this.domainUsers = options;
      this.showAdminUserLabel("admin_user", this.admin_user);
    },
    async getDefaults() {
      this.loading.getDefaults = true;
      this.error.getDefaults = "";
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
      this.timezoneList = [];
      taskResult.output.accepted_timezone_list.forEach((value) =>
        this.timezoneList.push({
          name: value,
          label: value,
          value: value,
        })
      );
      this.loading.getDefaults = false;
      this.isProxyInstalled = taskResult.output.proxy_status.proxy_installed;

      // build the authentication method options from the module-provided registry
      // (extensible: a new method appears here without changing this view)
      const methods = taskResult.output.available_authentication_methods || [
        { id: "password" },
        { id: "saml2" },
      ];
      this.authMethodList = methods.map((m) => ({
        name: m.id,
        value: m.id,
        label: this.$t("settings.authentication_method_" + m.id),
      }));
    },
    goToCertificates() {
      this.core.$router.push("/settings/tls-certificates");
    },
    validateChangeAdminPassword() {
      this.clearErrors();
      let isValidationOk = true;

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

          if (!this.error.confirmPassword) {
            this.error.confirmPassword = this.core.$t(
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
    async changeAdminPassword() {
      const isValidationOk = this.validateChangeAdminPassword();

      if (!isValidationOk) {
        return;
      }
      this.loading.setAdminPassword = true;
      const taskAction = "set-nethvoice-admin-password";
      const eventId = this.getUuid();

      // register to task error
      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.setAdminPasswordAborted
      );

      // register to task validation
      this.core.$root.$once(
        `${taskAction}-validation-failed-${eventId}`,
        this.setAdminPasswordValidationFailed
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
            title: this.$t("action." + taskAction),
            description: this.$t("common.processing"),
            eventId,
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
    setAdminPasswordValidationFailed(validationErrors) {
      this.loading.setAdminPassword = false;

      for (const validationError of validationErrors) {
        const param = validationError.parameter;

        // set i18n error message
        this.error[param] = this.$t("settings." + validationError.error);
      }
    },
    setAdminPasswordAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.setAdminPassword = this.$t("error.generic_error");
      this.loading.setAdminPassword = false;
    },
    setAdminPasswordCompleted() {
      this.nethvoice_admin_password = "";
      this.clearConfirmPasswordCommand++;
      this.loading.setAdminPassword = false;
    },
    onPasswordValidation(passwordValidation) {
      this.passwordValidation = passwordValidation;
    },
    async setAdminUser() {
      this.error.admin_user = "";
      this.error.setAdminUser = "";
      if (!this.admin_user) {
        this.error.admin_user = this.$t("settings.admin_user_required");
        this.focusElement("admin_user");
        return;
      }
      this.loading.setAdminUser = true;
      const taskAction = "set-admin-user";
      const eventId = this.getUuid();

      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.setAdminUserAborted
      );
      this.core.$root.$once(
        `${taskAction}-validation-failed-${eventId}`,
        this.setAdminUserValidationFailed
      );
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.setAdminUserCompleted
      );
      // the first step stores the administrator and revokes the previous
      // one; the task then waits for the restart of FreePBX, maybe for a long
      // time (until there are no active calls): read the configuration at
      // once, so that every text names the new administrator
      this.core.$root.$once(
        `${taskAction}-validation-ok-${eventId}`,
        this.setAdminUserValidationOk
      );

      const res = await to(
        this.createModuleTaskForApp(this.instanceName, {
          action: taskAction,
          data: { admin_user: this.admin_user },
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
        this.error.setAdminUser = this.getErrorMessage(err);
        this.loading.setAdminUser = false;
      }
    },
    setAdminUserValidationFailed(validationErrors) {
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
      this.error.setAdminUser = this.adminErrorMessage(taskResult);
      this.loading.setAdminUser = false;
    },
    setAdminUserValidationOk() {
      this.resetTwoFactorDoneFor = "";
      this.getConfiguration();
    },
    setAdminUserCompleted() {
      this.loading.setAdminUser = false;
      this.resetTwoFactorDoneFor = "";
      this.getConfiguration();
    },
    showResetTwoFactorModal() {
      this.error.resetAdminTwoFactor = "";
      this.resetTwoFactorDoneFor = "";
      this.isResetTwoFactorModalShown = true;
    },
    async resetAdminTwoFactor() {
      this.loading.resetAdminTwoFactor = true;
      this.error.resetAdminTwoFactor = "";
      const taskAction = "reset-admin-two-factor";
      const eventId = this.getUuid();
      const user = this.currentAdminUser;

      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        (taskResult, taskContext) => {
          console.error(`${taskContext.action} aborted`, taskResult);
          // the task returns a code for the known failures
          this.error.resetAdminTwoFactor = this.adminErrorMessage(taskResult);
          this.loading.resetAdminTwoFactor = false;
          this.isResetTwoFactorModalShown = false;
        }
      );
      this.core.$root.$once(`${taskAction}-completed-${eventId}`, () => {
        this.resetTwoFactorDoneFor = user;
        this.loading.resetAdminTwoFactor = false;
        this.isResetTwoFactorModalShown = false;
      });

      const res = await to(
        this.createModuleTaskForApp(this.instanceName, {
          action: taskAction,
          data: {},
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
        this.error.resetAdminTwoFactor = this.getErrorMessage(err);
        this.loading.resetAdminTwoFactor = false;
        this.isResetTwoFactorModalShown = false;
      }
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
    // light re-read of the configuration while the restart is pending
    async checkAdminUserApplied() {
      if (this.loading.checkAdminUserApplied || this.loading.getConfiguration) {
        return;
      }
      this.loading.checkAdminUserApplied = true;
      const taskAction = "get-configuration";
      const eventId = this.getUuid();
      const abortedEvent = `${taskAction}-aborted-${eventId}`;
      const completedEvent = `${taskAction}-completed-${eventId}`;
      const onAborted = () => {
        this.core.$root.$off(completedEvent, onCompleted);
        this.loading.checkAdminUserApplied = false;
      };
      const onCompleted = (taskContext, taskResult) => {
        this.core.$root.$off(abortedEvent, onAborted);
        this.loading.checkAdminUserApplied = false;
        const config = taskResult.output;
        if ((config.admin_user || "") !== this.currentAdminUser) {
          // changed elsewhere: reload the whole page
          this.getConfiguration();
          return;
        }
        this.adminUserApplied = config.admin_user_applied !== false;
        this.freepbxRunning = config.freepbx_running !== false;
      };
      this.core.$root.$once(abortedEvent, onAborted);
      this.core.$root.$once(completedEvent, onCompleted);

      const [err] = await to(
        this.createModuleTaskForApp(this.instanceName, {
          action: taskAction,
          extra: {
            title: this.$t("action." + taskAction),
            isNotificationHidden: true,
            eventId,
          },
        })
      );
      if (err) {
        console.error(`error creating task ${taskAction}`, err);
        this.core.$root.$off(abortedEvent, onAborted);
        this.core.$root.$off(completedEvent, onCompleted);
        this.loading.checkAdminUserApplied = false;
      }
    },
    goToSoftwareCenter() {
      this.core.$router.push("/software-center");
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
  },
};
</script>

<style scoped lang="scss">
@import "../styles/carbon-utils";

.subsection-title {
  margin-top: $spacing-07;
}

.admin-access-text {
  max-width: 38rem;
}

.admin-access-tabs ::v-deep .bx--tab-content {
  padding-left: 0;
  padding-right: 0;
}

// cv-tabs renders the Carbon scrollable tabs: every tab is 10rem wide and a
// longer label ("Interfaccia precedente") is cut. Size the tabs on their
// labels, never narrower than Carbon; on small screens the tab list keeps
// scrolling sideways (scrollable tabs have no dropdown mode)
.admin-access-tabs ::v-deep .bx--tabs--scrollable__nav-link,
.admin-access-tabs ::v-deep .bx--tabs--scrollable__nav-link:focus,
.admin-access-tabs ::v-deep .bx--tabs--scrollable__nav-link:active {
  width: auto;
  min-width: 10rem;
}

.domain-name {
  white-space: nowrap;
}

.consequences-list {
  list-style: disc;
  padding-left: 1.5rem;
}

.alerts-list {
  list-style: disc;
  padding-left: 1.5rem;
}

.idp-preview {
  max-width: 38rem;
  margin-top: 0.5rem;
  margin-bottom: 2rem;
}
.idp-preview-box {
  border: 1px solid $ui-03;
  border-radius: 6px;
  padding: 1rem;
  min-height: 7.5rem;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.75rem;
}
.idp-preview-button {
  background: $interactive-01;
  color: #fff;
  border-radius: 4px;
  padding: 0.5rem 0;
  width: 100%;
  max-width: 20rem;
  text-align: center;
  font-size: 0.875rem;
  font-weight: 500;
}
.idp-preview-idp {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  color: $text-02;
  font-size: 0.875rem;
}
.idp-preview-idp img {
  height: 1.25rem;
  width: auto;
}
.idp-preview-error {
  color: $text-02;
  font-size: 0.875rem;
}

// align the SP metadata snippet with the width of the other form inputs
.sp-metadata-field,
.sp-metadata-field ::v-deep .bx--snippet--single {
  max-width: 38rem;
}
</style>
