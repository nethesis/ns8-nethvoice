<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  focusElement,
  NeBadgeV2,
  NeButton,
  NeInlineNotification,
  NeSideDrawer,
  NeStepper,
  NeTextInput,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCheck } from '@fortawesome/free-solid-svg-icons'
import TwoFactorAuthenticatorSetup from '@/components/account/TwoFactorAuthenticatorSetup.vue'
import TwoFactorRecoveryCodes from '@/components/account/TwoFactorRecoveryCodes.vue'
import { useFocusReturn } from '@/composables/useFocusReturn'
import { useTwoFactorEnrollment } from '@/composables/useTwoFactorEnrollment'
import type { Focusable } from '@/lib/common'
import { OTP_MAX_LENGTH } from '@/lib/account/twoFactor'
import { useNotificationsStore } from '@/stores/notifications'

const { isShown = false } = defineProps<{ isShown: boolean }>()

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const notificationsStore = useNotificationsStore()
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
  reset,
  startSetup,
  enable: enableTwoFactor,
} = useTwoFactorEnrollment()

const copyFailed = ref(false)
const otpRef = useTemplateRef<Focusable>('otpRef')

useFocusReturn(() => isShown)

const step = computed(() => (recoveryCodes.value.length > 0 ? 2 : 1))

watch(
  () => isShown,
  () => {
    reset()

    if (!isShown) {
      return
    }
    copyFailed.value = false
    startSetup()
    focusElement(otpRef)
  },
)

function close() {
  if (enabling.value) {
    return
  }
  recoveryCodes.value = []
  emit('close')
}

async function enable() {
  if (!(await enableTwoFactor())) {
    focusElement(otpRef)
  }
}

async function copyAndClose() {
  try {
    await navigator.clipboard.writeText(recoveryCodes.value.join('\n'))
  } catch {
    copyFailed.value = true
    return
  }
  close()
  setTimeout(() => {
    notificationsStore.createNotification({
      kind: 'success',
      title: t('account.two_factor.codes_copied'),
      description: t('account.two_factor.codes_copied_description'),
    })
  }, 500)
}
</script>

<template>
  <NeSideDrawer
    :is-shown="isShown"
    :title="t('account.two_factor.enable_two_factor')"
    :close-aria-label="t('shell.close_side_drawer')"
    @close="close"
  >
    <form novalidate @submit.prevent="step === 1 ? enable() : copyAndClose()">
      <div class="flex flex-col gap-6">
        <NeStepper :current-step="step" :total-steps="2" :step-label="t('ne_stepper.step')" />
        <template v-if="step === 1">
          <p class="text-secondary-neutral">{{ t('account.two_factor.setup_description') }}</p>
          <TwoFactorAuthenticatorSetup
            :setup="setup"
            :qr-code="qrCode"
            :loading="settingUp"
            :error="setupError"
            @retry="startSetup"
          />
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
            v-if="enableErrorDescription"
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
          <TwoFactorRecoveryCodes v-model:copy-failed="copyFailed" :codes="recoveryCodes" />
        </template>
      </div>
      <hr class="my-8" />
      <div class="flex justify-end gap-3">
        <NeButton type="button" kind="tertiary" size="lg" :disabled="enabling" @click="close">
          {{ step === 1 ? t('common.cancel') : t('common.close') }}
        </NeButton>
        <NeButton
          v-if="step === 1"
          type="submit"
          kind="primary"
          size="lg"
          :disabled="enabling || !setup"
          :loading="enabling"
        >
          {{ t('account.two_factor.enable') }}
        </NeButton>
        <NeButton v-else type="submit" kind="primary" size="lg">
          {{ t('account.two_factor.copy_and_close') }}
        </NeButton>
      </div>
    </form>
  </NeSideDrawer>
</template>
