//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation, useQueryCache } from '@pinia/colada'
import {
  enableTwoFactor,
  getQrCode,
  getTwoFactorFailure,
  startTwoFactorSetup,
  TWO_FACTOR_KEY,
  validateOtp,
} from '@/lib/account/twoFactor'
import { describeError } from '@/stores/notifications'
import { useLoginStore } from '@/stores/login'

export const useTwoFactorEnrollment = () => {
  const { t } = useI18n()
  const queryCache = useQueryCache()
  const loginStore = useLoginStore()

  const otp = ref('')
  const otpIssue = ref('')
  const recoveryCodes = ref<string[]>([])

  const {
    mutateAsync: setupMutateAsync,
    data: setup,
    isLoading: settingUp,
    error: setupError,
    reset: setupReset,
  } = useMutation({
    mutation: () => startTwoFactorSetup(),
  })

  const {
    mutateAsync: enableMutateAsync,
    isLoading: enabling,
    error: enableError,
    reset: enableReset,
  } = useMutation({
    mutation: async (code: string) => {
      const enabled = await enableTwoFactor(code)

      // The old key no longer works: replace it before any other request.
      loginStore.replaceSecretKey(enabled.secretkey)
      return enabled.recoveryCodes
    },
    onSuccess(codes) {
      recoveryCodes.value = codes
    },
    onSettled: () => {
      queryCache.invalidateQueries({ key: [TWO_FACTOR_KEY] })
    },
  })

  const qrCode = computed(() => (setup.value ? getQrCode(setup.value.url) : null))

  const isAlreadyEnabled = computed(
    () =>
      getTwoFactorFailure(setupError.value).kind === 'already_enabled' ||
      getTwoFactorFailure(enableError.value).kind === 'already_enabled',
  )

  const enableErrorDescription = computed(() => {
    if (!enableError.value) {
      return ''
    }
    const failure = getTwoFactorFailure(enableError.value)

    if (failure.kind === 'field') {
      return ''
    }
    if (failure.kind === 'locked') {
      return t('account.two_factor.too_many_attempts_description')
    }
    if (failure.kind === 'setup_required') {
      return t('account.two_factor.setup_required_description')
    }
    if (failure.kind === 'already_enabled') {
      return t('account.two_factor.already_enabled_description')
    }
    return describeError(enableError.value)
  })

  function reset() {
    otp.value = ''
    otpIssue.value = ''
    recoveryCodes.value = []
    enableReset()
    setupReset()
  }

  function startSetup() {
    setupMutateAsync().catch(() => undefined)
  }

  async function enable(): Promise<boolean> {
    enableReset()
    otpIssue.value = validateOtp(otp.value)

    if (otpIssue.value) {
      return false
    }
    try {
      await enableMutateAsync(otp.value)
      return true
    } catch (error) {
      const failure = getTwoFactorFailure(error)

      if (failure.kind === 'field') {
        otpIssue.value = failure.message
      }
      return false
    }
  }

  return {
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
    reset,
    startSetup,
    enable,
  }
}
