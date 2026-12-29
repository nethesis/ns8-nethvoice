<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation, useQueryCache } from '@pinia/colada'
import { focusElement, NeInlineNotification, NeModal, NeTextInput } from '@nethesis/vue-components'
import { useFocusReturn } from '@/composables/useFocusReturn'
import type { Focusable } from '@/lib/common'
import {
  disableTwoFactor,
  getTwoFactorFailure,
  OTP_MAX_LENGTH,
  TWO_FACTOR_KEY,
  validateOtp,
  validatePassword,
  type TwoFactorField,
} from '@/lib/account/twoFactor'
import { describeError, useNotificationsStore } from '@/stores/notifications'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'

const { visible = false } = defineProps<{ visible: boolean }>()

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const queryCache = useQueryCache()
const notificationsStore = useNotificationsStore()
const runtimeConfigStore = useRuntimeConfigStore()

const password = ref('')
const otp = ref('')
const issues = ref<Partial<Record<TwoFactorField, string>>>({})
const passwordRef = useTemplateRef<Focusable>('passwordRef')
const otpRef = useTemplateRef<Focusable>('otpRef')

useFocusReturn(() => visible)

const { mutateAsync, isLoading, error, reset } = useMutation({
  mutation: (input: { password: string; otp: string }) =>
    disableTwoFactor(input.password, input.otp),
  onSuccess() {
    setTimeout(() => {
      notificationsStore.createNotification({
        kind: 'success',
        title: t('account.two_factor.disabled_title'),
        description: t('account.two_factor.disabled_description'),
      })
    }, 500)
    emit('close')
  },
  onSettled: () => {
    queryCache.invalidateQueries({ key: [TWO_FACTOR_KEY] })
  },
})

const errorDescription = computed(() => {
  if (!error.value) {
    return ''
  }
  const failure = getTwoFactorFailure(error.value)

  if (failure.kind === 'field') {
    return ''
  }
  if (failure.kind === 'locked') {
    return t('account.two_factor.too_many_attempts_description')
  }
  return describeError(error.value)
})

watch(
  () => visible,
  () => {
    if (!visible) {
      return
    }
    password.value = ''
    otp.value = ''
    issues.value = {}
    reset()
    focusElement(passwordRef)
  },
)

function requestClose() {
  if (!isLoading.value) {
    emit('close')
  }
}

function submitFromField(event: KeyboardEvent) {
  if (event.target instanceof HTMLInputElement) {
    event.preventDefault()
    confirm()
  }
}

async function confirm() {
  reset()
  const passwordIssue = validatePassword(password.value)
  const otpIssue = validateOtp(otp.value)
  issues.value = {
    ...(passwordIssue ? { password: passwordIssue } : {}),
    ...(otpIssue ? { otp: otpIssue } : {}),
  }

  if (passwordIssue) {
    focusElement(passwordRef)
    return
  }
  if (otpIssue) {
    focusElement(otpRef)
    return
  }
  try {
    await mutateAsync({ password: password.value, otp: otp.value })
  } catch (failure) {
    const parsed = getTwoFactorFailure(failure)

    if (parsed.kind === 'field') {
      issues.value = { [parsed.field]: parsed.message }
      focusElement(parsed.field === 'password' ? passwordRef : otpRef)
    }
  }
}
</script>

<template>
  <NeModal
    :visible="visible"
    :title="t('account.two_factor.disable_two_factor')"
    kind="warning"
    :primary-label="t('account.two_factor.disable')"
    :cancel-label="t('common.cancel')"
    primary-button-kind="danger"
    :primary-button-disabled="isLoading"
    :primary-button-loading="isLoading"
    :close-aria-label="t('common.close')"
    @close="requestClose"
    @primary-click="confirm"
  >
    <form
      class="flex flex-col gap-6"
      novalidate
      @submit.prevent="confirm"
      @keydown.enter="submitFromField"
    >
      <p>
        {{
          t('account.two_factor.disable_confirmation', {
            cti: runtimeConfigStore.config.ctiProductName,
          })
        }}
      </p>
      <NeTextInput
        ref="passwordRef"
        v-model="password"
        is-password
        autocomplete="current-password"
        :label="t('account.two_factor.account_password')"
        :show-password-label="t('ne_text_input.show_password')"
        :hide-password-label="t('ne_text_input.hide_password')"
        :invalid-message="issues.password ? t(issues.password) : ''"
        :disabled="isLoading"
      />
      <NeTextInput
        ref="otpRef"
        v-model="otp"
        :label="t('account.two_factor.verification_code')"
        :helper-text="t('account.two_factor.disable_code_helper')"
        :invalid-message="issues.otp ? t(issues.otp) : ''"
        :maxlength="OTP_MAX_LENGTH"
        autocomplete="one-time-code"
        :disabled="isLoading"
      />
      <NeInlineNotification
        v-if="errorDescription"
        kind="error"
        :title="t('account.two_factor.cannot_disable')"
        :description="errorDescription"
      />
    </form>
  </NeModal>
</template>
