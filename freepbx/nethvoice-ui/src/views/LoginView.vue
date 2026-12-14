<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faArrowLeft, faArrowRightToBracket } from '@fortawesome/free-solid-svg-icons'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import * as v from 'valibot'
import {
  NeButton,
  NeCheckbox,
  NeInlineNotification,
  NeLink,
  NeTextInput,
  focusElement,
} from '@nethesis/vue-components'
import { useLoginStore } from '@/stores/login'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import { useSignInSplashStore } from '@/stores/signInSplash'
import { useThemeStore } from '@/stores/theme'
import { LoginSchema, SignInError, type SignInFailure } from '@/lib/auth'
import type { Focusable } from '@/lib/common'
import { getInternalRedirect } from '@/lib/setup/guard'
import { LEGACY_WIZARD_URL } from '@/lib/config'
import { preloadRoute } from '@/lib/routePreload'
import {
  prefetchPhoneIslandRuntimeWhenIdle,
  stopPhoneIslandRuntimePrefetch,
} from '@/lib/adminPhone/runtimePreload'
import BrandLogo from '@/components/shell/BrandLogo.vue'
import LoginBackgroundLight from '@/assets/login/nethvoice-login-bg-light.svg?no-inline'
import LoginBackgroundDark from '@/assets/login/nethvoice-login-bg-dark.svg?no-inline'

type LoginError = '' | SignInFailure

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const loginStore = useLoginStore()
const runtimeConfigStore = useRuntimeConfigStore()
const splashStore = useSignInSplashStore()
const themeStore = useThemeStore()

const username = ref(loginStore.rememberedUsername())
const password = ref('')
const rememberUsername = ref(loginStore.rememberedUsername() !== '')
const loading = ref(false)
const loginError = ref<LoginError>('')
const retryAfter = ref<number | null>(null)
const validationIssues = ref<Partial<Record<'username' | 'password' | 'otp', string>>>({})
const otpStep = ref(false)
const otp = ref('')
const usernameRef = useTemplateRef<Focusable>('usernameRef')
const passwordRef = useTemplateRef<Focusable>('passwordRef')
const otpRef = useTemplateRef<Focusable>('otpRef')

const customBackgroundFailed = ref(false)

const backgroundUrl = computed(() => {
  if (!runtimeConfigStore.loaded) {
    return ''
  }
  const customUrl = runtimeConfigStore.config.loginBackgroundUrl

  if (customUrl && !customBackgroundFailed.value) {
    return customUrl
  }
  return themeStore.isLight ? LoginBackgroundLight : LoginBackgroundDark
})

const loginErrorDescription = computed(() => {
  if (loginError.value === 'too_many_attempts' && retryAfter.value !== null) {
    const minutes = Math.max(1, Math.ceil(retryAfter.value / 60))
    return t('login.too_many_attempts_retry', minutes)
  }
  return t(`login.${loginError.value}_description`, { brand: runtimeConfigStore.config.brandName })
})

watch(
  () => runtimeConfigStore.config.loginBackgroundUrl,
  () => {
    customBackgroundFailed.value = false
  },
)

function validate(): boolean {
  validationIssues.value = {}
  const result = v.safeParse(LoginSchema, { username: username.value, password: password.value })

  if (result.success) {
    return true
  }

  for (const issue of result.issues) {
    const field = issue.path?.[0].key

    if ((field === 'username' || field === 'password') && !validationIssues.value[field]) {
      validationIssues.value[field] = issue.message
    }
  }

  if (validationIssues.value.username) {
    focusElement(usernameRef)
  } else {
    focusElement(passwordRef)
  }
  return false
}

function validateOtp(): boolean {
  validationIssues.value = otp.value.trim() ? {} : { otp: 'login.otp_required' }

  if (validationIssues.value.otp) {
    focusElement(otpRef)
    return false
  }
  return true
}

function backToPassword() {
  otpStep.value = false
  otp.value = ''
  password.value = ''
  loginError.value = ''
  validationIssues.value = {}
  focusElement(passwordRef)
}

// The test phone opens once signed in: its runtime downloads while the user types, never
// along with the sign-in.
onMounted(() => {
  void prefetchPhoneIslandRuntimeWhenIdle()
})

onBeforeUnmount(stopPhoneIslandRuntimePrefetch)

async function signIn() {
  if (loading.value) {
    return
  }
  loginError.value = ''

  if (!(otpStep.value ? validateOtp() : validate())) {
    return
  }
  loading.value = true
  const landing = getInternalRedirect(route.query.redirect) ?? { name: 'dashboard' }
  stopPhoneIslandRuntimePrefetch()
  preloadRoute(router, landing)

  try {
    await loginStore.login(
      username.value.trim(),
      password.value,
      rememberUsername.value,
      otpStep.value ? otp.value.trim() : '',
    )
  } catch (error) {
    const failure = error instanceof SignInError ? error.failure : 'generic'
    loading.value = false
    void prefetchPhoneIslandRuntimeWhenIdle()

    if (failure === 'otp_required') {
      otpStep.value = true
      otp.value = ''
      await nextTick()
      focusElement(otpRef)
      return
    }
    if (failure === 'invalid_credentials' && otpStep.value) {
      otpStep.value = false
      password.value = ''
    }
    loginError.value = failure
    retryAfter.value = error instanceof SignInError ? error.retryAfter : null
    if (failure === 'invalid_otp') {
      otp.value = ''
    }
    await nextTick()
    focusElement(otpStep.value ? otpRef : passwordRef)
    return
  }

  try {
    await splashStore.navigateAfterSignIn(() => router.push(landing))
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="relative isolate flex min-h-full items-center justify-center px-4 py-10">
    <img
      v-if="backgroundUrl"
      :src="backgroundUrl"
      alt=""
      class="fixed inset-0 -z-10 size-full object-cover object-center"
      data-testid="login-background"
      @error="customBackgroundFailed = true"
    />
    <div
      class="elevation-1 flex w-full max-w-125 flex-col gap-6 rounded-xl px-6 py-14 shadow-lg sm:px-10"
      data-testid="login-card"
    >
      <div class="flex flex-col items-center gap-5">
        <BrandLogo variant="login" class="h-10 w-auto max-w-full object-contain" />
        <h1 class="text-primary-active text-center text-2xl">{{ $t('login.product_label') }}</h1>
      </div>
      <form class="flex flex-col gap-6" novalidate @submit.prevent="signIn">
        <NeInlineNotification
          v-if="loginStore.signInAgain && !loginError"
          kind="info"
          :title="$t('login.sign_in_again')"
          :description="$t('login.sign_in_again_description')"
          data-testid="sign-in-again"
        />
        <NeInlineNotification
          v-else-if="loginStore.accessRemoved && !loginError"
          kind="warning"
          :title="$t('login.access_removed')"
          :description="
            $t('login.access_removed_description', { brand: runtimeConfigStore.config.brandName })
          "
          data-testid="access-removed"
        />
        <NeInlineNotification
          v-else-if="loginStore.sessionExpired && !loginError"
          kind="warning"
          :title="
            loginStore.sessionEndReason === 'expired'
              ? $t('login.session_expired')
              : $t('login.session_ended')
          "
          :description="
            loginStore.sessionEndReason === 'expired'
              ? $t('login.session_expired_description')
              : $t('login.session_ended_description')
          "
          data-testid="session-ended"
        />
        <NeInlineNotification
          v-else-if="loginStore.previousInterfaceUser && !loginError"
          kind="info"
          :title="$t('login.previous_interface_session')"
          data-testid="previous-interface-session"
        >
          <template #description>
            <span class="flex flex-col gap-2">
              <span>
                {{
                  $t('login.previous_interface_session_description', {
                    user: loginStore.previousInterfaceUser,
                  })
                }}
              </span>
              <NeLink :href="LEGACY_WIZARD_URL" class="self-start">
                {{ $t('shell.open_legacy_wizard') }}
              </NeLink>
            </span>
          </template>
        </NeInlineNotification>
        <NeInlineNotification
          v-if="loginError"
          kind="error"
          :title="$t(`login.${loginError}`)"
          :description="loginErrorDescription"
        >
          <template v-if="loginError === 'previous_interface_account'" #description>
            <span class="flex flex-col gap-2">
              <span>{{ loginErrorDescription }}</span>
              <NeLink :href="LEGACY_WIZARD_URL" class="self-start">
                {{ $t('shell.open_legacy_wizard') }}
              </NeLink>
            </span>
          </template>
        </NeInlineNotification>
        <div v-if="otpStep" class="flex flex-col gap-6">
          <p class="text-secondary-neutral">{{ $t('login.otp_description') }}</p>
          <NeTextInput
            id="otp"
            ref="otpRef"
            v-model="otp"
            :label="$t('login.verification_code')"
            :helper-text="$t('login.verification_code_helper')"
            :invalid-message="validationIssues.otp ? $t(validationIssues.otp) : ''"
            :disabled="loading"
            :maxlength="64"
            autocomplete="one-time-code"
            autocapitalize="none"
            spellcheck="false"
          />
          <NeButton
            type="button"
            kind="tertiary"
            class="self-start"
            :disabled="loading"
            @click="backToPassword"
          >
            <template #prefix>
              <FontAwesomeIcon :icon="faArrowLeft" class="size-4" aria-hidden="true" />
            </template>
            {{ $t('common.back') }}
          </NeButton>
        </div>
        <div v-else class="flex flex-col gap-8">
          <NeTextInput
            id="username"
            ref="usernameRef"
            v-model="username"
            :label="$t('login.username')"
            :invalid-message="validationIssues.username ? $t(validationIssues.username) : ''"
            :disabled="loading"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
          />
          <div class="flex flex-col gap-3">
            <NeTextInput
              id="password"
              ref="passwordRef"
              v-model="password"
              is-password
              :label="$t('login.password')"
              :show-password-label="$t('ne_text_input.show_password')"
              :hide-password-label="$t('ne_text_input.hide_password')"
              :invalid-message="validationIssues.password ? $t(validationIssues.password) : ''"
              :disabled="loading"
              autocomplete="current-password"
              class="[&_button]:focus:ring-primary-500 dark:[&_button]:focus:ring-primary-300 [&_button]:self-stretch [&_button]:rounded-r-md [&_button]:focus:ring-2 [&_button]:focus:outline-hidden [&_button]:focus:ring-inset"
            />
            <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
              <NeCheckbox id="remember-username" v-model="rememberUsername" :disabled="loading">
                <span class="font-normal">{{ $t('login.remember_username') }}</span>
              </NeCheckbox>
              <NeLink
                v-if="runtimeConfigStore.showDocs"
                :href="runtimeConfigStore.docsUrl"
                target="_blank"
                rel="noreferrer"
                class="focus:ring-primary-500 dark:focus:ring-primary-300 dark:focus:ring-offset-primary-950 ml-auto rounded-sm whitespace-nowrap focus:ring-2 focus:ring-offset-2 focus:ring-offset-white focus:outline-hidden"
              >
                {{ $t('common.need_help') }}
              </NeLink>
            </div>
          </div>
        </div>
        <NeButton
          kind="primary"
          size="lg"
          type="submit"
          class="w-full"
          :loading="loading"
          :disabled="loading"
        >
          <template #prefix>
            <FontAwesomeIcon :icon="faArrowRightToBracket" class="size-4" aria-hidden="true" />
          </template>
          {{ $t('login.sign_in') }}
        </NeButton>
      </form>
    </div>
  </div>
</template>
