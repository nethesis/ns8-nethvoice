<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import {
  focusElement,
  NeBadgeV2,
  NeButton,
  NeHeading,
  NeInlineNotification,
  NeStepper,
  NeTextInput,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faArrowRightFromBracket, faCheck } from '@fortawesome/free-solid-svg-icons'
import BrandLogo from '@/components/shell/BrandLogo.vue'
import TwoFactorAuthenticatorSetup from '@/components/account/TwoFactorAuthenticatorSetup.vue'
import TwoFactorRecoveryCodes from '@/components/account/TwoFactorRecoveryCodes.vue'
import { useTwoFactorEnrollment } from '@/composables/useTwoFactorEnrollment'
import { OTP_MAX_LENGTH } from '@/lib/account/twoFactor'
import type { Focusable } from '@/lib/common'
import { isSuperadmin } from '@/lib/permissions/permissions'
import { getInternalRedirect } from '@/lib/setup/guard'
import { useMe } from '@/queries/permissions/me'
import { useLoginStore } from '@/stores/login'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'

const TOTAL_STEPS = 4

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const loginStore = useLoginStore()
const runtimeConfigStore = useRuntimeConfigStore()
const { state: meState, refetch: refetchMe } = useMe()
const {
  otp,
  otpIssue,
  recoveryCodes,
  setup,
  settingUp,
  setupError,
  qrCode,
  enabling,
  enableErrorDescription,
  isAlreadyEnabled,
  startSetup,
  enable,
} = useTwoFactorEnrollment()

const step = ref(1)
const copyFailed = ref(false)
const continuing = ref(false)
const preparing = ref(false)
const otpRef = useTemplateRef<Focusable>('otpRef')
const headingRef = useTemplateRef<HTMLElement>('headingRef')

const brand = computed(() => runtimeConfigStore.config.brandName)

const requiredReason = computed(() =>
  meState.value.data?.administrator
    ? t('two_factor_setup.required_administrator', { brand: brand.value })
    : t('two_factor_setup.required_by_administrator', { brand: brand.value }),
)

const stepTitle = computed(
  () =>
    [
      t('two_factor_setup.title'),
      t('two_factor_setup.scan_title'),
      t('two_factor_setup.code_title'),
      t('two_factor_setup.recovery_codes_title'),
    ][step.value - 1],
)

watch(step, async () => {
  await nextTick()
  if (step.value === 3) {
    focusElement(otpRef)
  } else {
    headingRef.value?.focus()
  }
})

watch(isAlreadyEnabled, async (alreadyEnabled) => {
  if (alreadyEnabled) {
    await loginStore.logout(true)
    await router.replace({ name: 'login' })
  }
})

function goToScan() {
  step.value = 2
  if (!setup.value && !settingUp.value) {
    startSetup()
  }
}

async function verify() {
  if (!(await enable())) {
    focusElement(otpRef)
    return
  }
  step.value = 4
  preparing.value = true

  try {
    const me = await refetchMe()

    if (me.data && isSuperadmin(me.data.permissions)) {
      await loginStore.openFreepbxSession()
    }
  } finally {
    preparing.value = false
  }
}

async function finish() {
  continuing.value = true

  try {
    await router.replace(getInternalRedirect(route.query.redirect) ?? { name: 'dashboard' })
  } finally {
    continuing.value = false
  }
}

async function signOut() {
  await loginStore.logout()
  await router.push({ name: 'login' })
}

function submit() {
  if (step.value === 1) {
    goToScan()
  } else if (step.value === 2) {
    step.value = 3
  } else if (step.value === 3) {
    void verify()
  } else if (!preparing.value) {
    void finish()
  }
}
</script>

<template>
  <div class="elevation-1 flex min-h-full items-start justify-center px-4 py-10 sm:items-center">
    <div class="flex w-full max-w-2xl flex-col gap-8" data-testid="two-factor-setup">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <BrandLogo class="h-8 w-auto max-w-full object-contain" />
        <NeButton kind="tertiary" :disabled="enabling" @click="signOut">
          <template #prefix>
            <FontAwesomeIcon :icon="faArrowRightFromBracket" class="size-4" aria-hidden="true" />
          </template>
          {{ t('shell.sign_out') }}
        </NeButton>
      </div>
      <form class="flex flex-col gap-6" novalidate @submit.prevent="submit">
        <NeStepper
          :current-step="step"
          :total-steps="TOTAL_STEPS"
          :step-label="t('ne_stepper.step')"
        />
        <div ref="headingRef" tabindex="-1" class="outline-hidden">
          <NeHeading tag="h1">{{ stepTitle }}</NeHeading>
        </div>
        <template v-if="step === 1">
          <p>{{ requiredReason }}</p>
          <p class="text-secondary-neutral">
            {{
              t('two_factor_setup.description', { cti: runtimeConfigStore.config.ctiProductName })
            }}
          </p>
          <NeInlineNotification
            kind="info"
            :title="t('two_factor_setup.app_title')"
            :description="t('two_factor_setup.app_description')"
          />
        </template>
        <template v-else-if="step === 2">
          <p class="text-secondary-neutral">{{ t('two_factor_setup.scan_description') }}</p>
          <TwoFactorAuthenticatorSetup
            :setup="setup"
            :qr-code="qrCode"
            :loading="settingUp"
            :error="isAlreadyEnabled ? null : setupError"
            @retry="startSetup"
          />
        </template>
        <template v-else-if="step === 3">
          <p class="text-secondary-neutral">{{ t('two_factor_setup.code_description') }}</p>
          <NeTextInput
            ref="otpRef"
            v-model="otp"
            :label="t('account.two_factor.verification_code')"
            :helper-text="t('account.two_factor.verification_code_helper')"
            :invalid-message="otpIssue ? t(otpIssue) : ''"
            :maxlength="OTP_MAX_LENGTH"
            autocomplete="one-time-code"
            inputmode="numeric"
            :disabled="enabling"
          />
          <NeInlineNotification
            v-if="enableErrorDescription && !isAlreadyEnabled"
            kind="error"
            :title="t('account.two_factor.cannot_enable')"
            :description="enableErrorDescription"
          />
        </template>
        <template v-else>
          <NeBadgeV2 kind="green" class="self-start">
            <FontAwesomeIcon :icon="faCheck" class="size-4" aria-hidden="true" />
            {{ t('account.two_factor.enabled_badge') }}
          </NeBadgeV2>
          <TwoFactorRecoveryCodes
            v-model:copy-failed="copyFailed"
            :codes="recoveryCodes"
            copy-button
          />
        </template>
        <hr />
        <div class="flex flex-wrap justify-end gap-3">
          <NeButton
            v-if="step === 2 || step === 3"
            type="button"
            kind="tertiary"
            size="lg"
            :disabled="enabling"
            @click="step -= 1"
          >
            {{ t('common.back') }}
          </NeButton>
          <NeButton
            type="submit"
            kind="primary"
            size="lg"
            :disabled="enabling || continuing || preparing || (step === 2 && !setup)"
            :loading="enabling || continuing || preparing"
          >
            {{
              step === 3
                ? t('account.two_factor.enable')
                : step === 4
                  ? t('two_factor_setup.continue_to', { brand })
                  : t('common.next')
            }}
          </NeButton>
        </div>
      </form>
    </div>
  </div>
</template>
