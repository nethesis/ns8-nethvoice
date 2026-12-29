<template lang="html">
  <div class="login-page">
    <img
      v-if="customBackgroundSrc"
      :src="customBackgroundSrc"
      alt=""
      class="login-background"
      data-testid="login-background"
      @error="customBackgroundFailed = true"
    />
    <picture v-else>
      <source :srcset="defaultBackgrounds.dark" media="(prefers-color-scheme: dark)" />
      <img
        :src="defaultBackgrounds.light"
        alt=""
        class="login-background"
        data-testid="login-background"
      />
    </picture>
    <main class="login-card">
      <div class="login-header">
        <img
          v-if="customLogoSrc"
          :src="customLogoSrc"
          :alt="logoAlt"
          class="login-logo"
          data-testid="login-logo"
          @error="customLogoFailed = true"
        />
        <picture v-else-if="showStockLogo">
          <source :srcset="stockLogos.dark" media="(prefers-color-scheme: dark)" />
          <img
            :src="stockLogos.light"
            :alt="logoAlt"
            class="login-logo"
            data-testid="login-logo"
          />
        </picture>
        <span v-else class="login-brand" data-testid="login-brand">
          {{ brand }}
        </span>
        <h1 class="login-product">{{ $t("login.product_label") }}</h1>
      </div>
      <form class="login-form" novalidate @submit.prevent="doLogin()">
        <div
          v-if="sessionExpired && !error"
          class="login-notification login-notification-warning"
          data-testid="login-session-expired"
        >
          <LoginIcon name="triangleExclamation" class="login-notification-icon" />
          <div>
            <h2 class="login-notification-title">
              {{ $t("login.session_expired") }}
            </h2>
            <p class="login-notification-description">
              {{ $t("login.session_expired_description") }}
            </p>
          </div>
        </div>
        <div
          v-if="error"
          class="login-notification login-notification-error"
          role="alert"
          data-testid="login-error"
        >
          <LoginIcon name="circleXmark" class="login-notification-icon" />
          <div>
            <h2 class="login-notification-title">{{ errorTitle }}</h2>
            <p class="login-notification-description">
              {{ errorDescription }}
            </p>
          </div>
        </div>
        <div class="login-fields">
          <div class="login-field">
            <label class="login-label" for="username">
              {{ $t("login.username") }}
            </label>
            <input
              id="username"
              ref="username"
              v-model="username"
              class="login-input"
              type="text"
              autocomplete="username"
              autocapitalize="none"
              spellcheck="false"
              :disabled="loading"
            />
          </div>
          <div class="login-password-group">
            <div class="login-field">
              <label class="login-label" for="password">
                {{ $t("login.password") }}
              </label>
              <div class="login-password">
                <input
                  id="password"
                  ref="password"
                  v-model="password"
                  class="login-input"
                  :type="passwordVisible ? 'text' : 'password'"
                  autocomplete="current-password"
                  :disabled="loading"
                />
                <button
                  type="button"
                  class="login-password-toggle"
                  :aria-label="
                    passwordVisible
                      ? $t('login.hide_password')
                      : $t('login.show_password')
                  "
                  :title="
                    passwordVisible
                      ? $t('login.hide_password')
                      : $t('login.show_password')
                  "
                  :disabled="loading"
                  data-testid="login-password-toggle"
                  @click="passwordVisible = !passwordVisible"
                >
                  <LoginIcon :name="passwordVisible ? 'eyeSlash' : 'eye'" />
                </button>
              </div>
            </div>
            <div class="login-checkbox">
              <input
                id="remember-username"
                v-model="rememberUsername"
                type="checkbox"
                :disabled="loading"
              />
              <label for="remember-username">
                {{ $t("login.remember_username") }}
              </label>
            </div>
          </div>
        </div>
        <button
          type="submit"
          class="login-submit"
          :disabled="loading"
          :aria-busy="loading ? 'true' : 'false'"
        >
          <span v-if="loading" class="login-spinner" aria-hidden="true"></span>
          <LoginIcon v-else name="arrowRightToBracket" />
          {{ $t("login.sign_in") }}
        </button>
      </form>
    </main>
  </div>
</template>

<script>
import "@fontsource/poppins/400.css";
import "@fontsource/poppins/500.css";
import LoginIcon from "../components/LoginIcon.vue";
import LoginService from "../services/login";
import StorageService from "../services/storage";
import {
  brandName,
  customLoginBackgroundUrl,
  customLoginLogoUrl,
  isRebranded,
} from "../services/loginBranding";
import LoginBackgroundLight from "../assets/login/nethvoice-login-bg-light.svg";
import LoginBackgroundDark from "../assets/login/nethvoice-login-bg-dark.svg";
import LogoLight from "../assets/login/logo-light.svg";
import LogoDark from "../assets/login/logo-dark.svg";

const REMEMBERED_USERNAME_KEY = "rememberedUsername";
const ENTERPRISE_MESSAGE = "Reports available only on Enterprise version";

const signInError = (response) => {
  const status = (response && response.status) || 0;
  const message = response && response.body && response.body.message;

  if (message === ENTERPRISE_MESSAGE) {
    return "enterprise_version";
  }
  if (status === 0) {
    return "network";
  }
  if (status === 429) {
    return "too_many_attempts";
  }
  if (status === 400 || status === 401) {
    return "invalid_credentials";
  }
  return "generic";
};

export default {
  name: "Login",
  components: { LoginIcon },
  data() {
    return {
      username: "",
      password: "",
      rememberUsername: false,
      passwordVisible: false,
      error: false,
      loading: false,
      sessionExpired: false,
      customLogoFailed: false,
      customBackgroundFailed: false,
      defaultBackgrounds: {
        light: LoginBackgroundLight,
        dark: LoginBackgroundDark,
      },
      stockLogos: {
        light: LogoLight,
        dark: LogoDark,
      },
    };
  },
  mixins: [LoginService, StorageService],
  computed: {
    config() {
      return this.$root.config;
    },
    brand() {
      return brandName(this.config);
    },
    logoAlt() {
      return this.$t("login.brand_logo", { brand: this.brand });
    },
    customLogoSrc() {
      return this.customLogoFailed ? "" : customLoginLogoUrl(this.config);
    },
    showStockLogo() {
      return !isRebranded(this.config);
    },
    customBackgroundSrc() {
      return this.customBackgroundFailed
        ? ""
        : customLoginBackgroundUrl(this.config);
    },
    errorTitle() {
      return this.$t(`login.${this.error}`);
    },
    errorDescription() {
      return this.$t(`login.${this.error}_description`);
    },
  },
  created() {
    const remembered = this.readRememberedUsername();

    if (remembered) {
      this.username = remembered;
      this.rememberUsername = true;
    }
  },
  mounted() {
    this.$root.$on("logout", this.onLogout);
  },
  methods: {
    onLogout() {
      this.sessionExpired = true;
    },
    readRememberedUsername() {
      try {
        const value = this.get(REMEMBERED_USERNAME_KEY);
        return typeof value === "string" ? value : "";
      } catch (e) {
        return "";
      }
    },
    saveRememberedUsername(username) {
      try {
        if (this.rememberUsername && username) {
          this.set(REMEMBERED_USERNAME_KEY, username);
        } else {
          this.delete(REMEMBERED_USERNAME_KEY);
        }
      } catch (e) {
        this.rememberUsername = false;
      }
    },
    focusPassword() {
      this.$nextTick(() => {
        if (this.$refs.password) {
          this.$refs.password.focus();
        }
      });
    },
    doLogin() {
      this.loading = true;
      this.sessionExpired = false;

      const typedUsername = this.username.trim();
      const username = typedUsername.split("@")[0];

      this.execLogin(
        {
          username: username,
          password: this.password,
        },
        (success) => {
          this.loading = false;
          this.error = false;

          var loggedUser = success.body;
          loggedUser.username = username;

          this.set("loggedUser", loggedUser);
          this.saveRememberedUsername(typedUsername);
          this.username = this.rememberUsername ? typedUsername : "";
          this.password = "";
          this.passwordVisible = false;

          this.$parent.didLogin();
        },
        (error) => {
          this.loading = false;

          this.error = signInError(error);
          this.focusPassword();

          console.error(error.body);
        }
      );
    },
  },
};
</script>

<style lang="css" scoped>
.login-page {
  --login-primary-active: #047857;
  --login-primary-hover: #065f46;
  --login-primary-ring: #10b981;
  --login-elevation-0: #ffffff;
  --login-elevation-1: #f9fafb;
  --login-text-primary: #111827;
  --login-text-secondary: #374151;
  --login-text-button: #ffffff;
  --login-icon-neutral: #111827;
  --login-background-input: #ffffff;
  --login-ring-input: #d1d5db;
  --login-error-background: #ffe4e6;
  --login-error-border: #f43f5e;
  --login-error-icon: #be123c;
  --login-error-title: #9f1239;
  --login-error-text: #be123c;
  --login-warning-background: #fef3c7;
  --login-warning-border: #f59e0b;
  --login-warning-icon: #b45309;
  --login-warning-title: #92400e;
  --login-warning-text: #b45309;
  color-scheme: light;

  position: relative;
  isolation: isolate;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  min-height: 100vh;
  padding: 40px 16px;
  background-color: var(--login-elevation-0);
  color: var(--login-text-primary);
  font-family: Poppins, Avenir, Helvetica, Arial, sans-serif;
  font-size: 14px;
  line-height: 20px;
  text-align: left;
}

@media (prefers-color-scheme: dark) {
  .login-page {
    --login-primary-active: #10b981;
    --login-primary-hover: #6ee7b7;
    --login-primary-ring: #6ee7b7;
    --login-elevation-0: #030712;
    --login-elevation-1: #111827;
    --login-text-primary: #f9fafb;
    --login-text-secondary: #e5e7eb;
    --login-text-button: #030712;
    --login-icon-neutral: #f9fafb;
    --login-background-input: #030712;
    --login-ring-input: #6b7280;
    --login-error-background: #881337;
    --login-error-border: #fda4af;
    --login-error-icon: #fecdd3;
    --login-error-title: #ffe4e6;
    --login-error-text: #fecdd3;
    --login-warning-background: #b45309;
    --login-warning-border: #fcd34d;
    --login-warning-icon: #fef3c7;
    --login-warning-title: #fffbeb;
    --login-warning-text: #fef3c7;
    color-scheme: dark;
  }
}

.login-background {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: -1;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center;
}

.login-card {
  display: flex;
  flex-direction: column;
  gap: 24px;
  box-sizing: border-box;
  width: 100%;
  max-width: 500px;
  padding: 56px 24px;
  border-radius: 12px;
  background-color: var(--login-elevation-1);
  box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.1),
    0 4px 6px -4px rgba(0, 0, 0, 0.1);
}

@media (min-width: 640px) {
  .login-card {
    padding: 56px 40px;
  }
}

.login-header {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 20px;
}

.login-logo {
  display: block;
  width: auto;
  max-width: 100%;
  height: 40px;
  object-fit: contain;
}

.login-brand {
  max-width: 100%;
  color: var(--login-primary-active);
  font-size: 24px;
  font-weight: 500;
  line-height: 32px;
  text-align: center;
  overflow-wrap: anywhere;
}

.login-product {
  margin: 0;
  color: var(--login-primary-active);
  font-family: inherit;
  font-size: 24px;
  font-weight: 400;
  line-height: 32px;
  text-align: center;
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: 24px;
  margin: 0;
}

.login-notification {
  display: flex;
  gap: 12px;
  padding: 16px;
  border-left: 4px solid;
  border-radius: 6px;
}

.login-notification-icon {
  margin-top: 2px;
}

.login-notification-title {
  margin: 0 0 8px;
  font-family: inherit;
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
}

.login-notification-description {
  margin: 0;
}

.login-notification-error {
  border-color: var(--login-error-border);
  background-color: var(--login-error-background);
  color: var(--login-error-text);
}

.login-notification-error .login-notification-icon {
  color: var(--login-error-icon);
}

.login-notification-error .login-notification-title {
  color: var(--login-error-title);
}

.login-notification-warning {
  border-color: var(--login-warning-border);
  background-color: var(--login-warning-background);
  color: var(--login-warning-text);
}

.login-notification-warning .login-notification-icon {
  color: var(--login-warning-icon);
}

.login-notification-warning .login-notification-title {
  color: var(--login-warning-title);
}

.login-fields {
  display: flex;
  flex-direction: column;
  gap: 32px;
}

.login-password-group {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.login-field {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.login-label {
  color: var(--login-text-secondary);
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
}

.login-input {
  box-sizing: border-box;
  width: 100%;
  height: 36px;
  margin: 0;
  padding: 8px 12px;
  border: 0;
  border-radius: 6px;
  outline: none;
  background-color: var(--login-background-input);
  box-shadow: inset 0 0 0 1px var(--login-ring-input);
  color: var(--login-text-primary);
  font-family: inherit;
  font-size: 14px;
  line-height: 20px;
}

.login-input:focus {
  box-shadow: inset 0 0 0 2px var(--login-primary-ring);
}

.login-input:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.login-password {
  position: relative;
}

.login-password .login-input {
  padding-right: 44px;
}

.login-password-toggle {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0 6px 6px 0;
  outline: none;
  background: transparent;
  color: var(--login-icon-neutral);
  cursor: pointer;
}

.login-password-toggle:focus-visible {
  box-shadow: inset 0 0 0 2px var(--login-primary-ring);
}

.login-password-toggle:disabled {
  cursor: not-allowed;
}

.login-checkbox {
  display: flex;
  align-items: center;
  gap: 10px;
}

.login-checkbox input {
  width: 16px;
  height: 16px;
  margin: 0;
  accent-color: var(--login-primary-active);
  cursor: pointer;
}

.login-checkbox input:focus-visible {
  outline: 2px solid var(--login-primary-ring);
  outline-offset: 2px;
}

.login-checkbox label {
  color: var(--login-text-secondary);
  font-size: 14px;
  font-weight: 400;
  line-height: 20px;
  cursor: pointer;
}

.login-submit {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  box-sizing: border-box;
  width: 100%;
  margin: 0;
  padding: 8px 12px;
  border: 0;
  border-radius: 6px;
  outline: none;
  background-color: var(--login-primary-active);
  box-shadow: 0 1px 2px 0 rgba(0, 0, 0, 0.05);
  color: var(--login-text-button);
  font-family: inherit;
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  cursor: pointer;
  transition: background-color 0.2s;
}

.login-submit:hover:not(:disabled) {
  background-color: var(--login-primary-hover);
}

.login-submit:focus-visible {
  box-shadow: 0 0 0 2px var(--login-elevation-1),
    0 0 0 4px var(--login-primary-ring);
}

.login-submit:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.login-spinner {
  box-sizing: border-box;
  width: 16px;
  height: 16px;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: login-spin 0.8s linear infinite;
}

@keyframes login-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
