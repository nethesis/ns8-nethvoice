<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation, useQueryCache } from '@pinia/colada'
import {
  focusElement,
  NeBadgeV2,
  NeButton,
  NeFormItemLabel,
  NeInlineNotification,
  NeSideDrawer,
  NeSkeleton,
  NeStepper,
  NeTextInput,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCheck } from '@fortawesome/free-solid-svg-icons'
import ClickToCopy from '@/components/common/ClickToCopy.vue'
import { useFocusReturn } from '@/composables/useFocusReturn'
import type { Focusable } from '@/lib/common'
import {
  enableTwoFactor,
  getQrCode,
  getTwoFactorFailure,
  OTP_MAX_LENGTH,
  startTwoFactorSetup,
  TWO_FACTOR_KEY,
  validateOtp,
} from '@/lib/account/twoFactor'
import { describeError, useNotificationsStore } from '@/stores/notifications'

const { isShown = false } = defineProps<{ isShown: boolean }>()

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const queryCache = useQueryCache()
const notificationsStore = useNotificationsStore()

const otp = ref('')
const otpIssue = ref('')
const recoveryCodes = ref<string[]>([])
const copyFailed = ref(false)
const otpRef = useTemplateRef<Focusable>('otpRef')

useFocusReturn(() => isShown)

const {
  mutate: setupMutate,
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
  mutation: (code: string) => enableTwoFactor(code),
  onSuccess(codes) {
    recoveryCodes.value = codes
  },
  onSettled: () => {
    queryCache.invalidateQueries({ key: [TWO_FACTOR_KEY] })
  },
})

const step = computed(() => (recoveryCodes.value.length > 0 ? 2 : 1))
const qrCode = computed(() => (setup.value ? getQrCode(setup.value.url) : null))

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
  return describeError(enableError.value)
})

watch(
  () => isShown,
  () => {
    if (!isShown) {
      recoveryCodes.value = []
      return
    }
    otp.value = ''
    otpIssue.value = ''
    recoveryCodes.value = []
    copyFailed.value = false
    enableReset()
    setupReset()
    setupMutate()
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
  enableReset()
  otpIssue.value = validateOtp(otp.value)

  if (otpIssue.value) {
    focusElement(otpRef)
    return
  }
  try {
    await enableMutateAsync(otp.value)
  } catch (error) {
    const failure = getTwoFactorFailure(error)

    if (failure.kind === 'field') {
      otpIssue.value = failure.message
    }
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
          <NeSkeleton v-if="settingUp" :lines="6" />
          <NeInlineNotification
            v-else-if="setupError"
            kind="error"
            :title="t('account.two_factor.cannot_start_setup')"
            :description="describeError(setupError)"
            :primary-button-label="t('common.retry')"
            @primary-click="setupMutate()"
          />
          <template v-else-if="setup && qrCode">
            <div class="self-start rounded-md bg-white p-3">
              <svg
                :viewBox="`0 0 ${qrCode.size} ${qrCode.size}`"
                class="size-48 fill-gray-950"
                role="img"
                :aria-label="t('account.two_factor.qr_code')"
                shape-rendering="crispEdges"
                data-testid="two-factor-qr-code"
              >
                <path :d="qrCode.path" />
              </svg>
            </div>
            <div>
              <NeFormItemLabel class="mb-1!">{{
                t('account.two_factor.secret_key')
              }}</NeFormItemLabel>
              <p class="text-secondary-neutral mb-2 text-sm">
                {{ t('account.two_factor.secret_key_helper') }}
              </p>
              <ClickToCopy class="font-mono wrap-anywhere" :text="setup.key" />
            </div>
          </template>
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
          <div>
            <NeFormItemLabel class="mb-1!">{{
              t('account.two_factor.recovery_codes')
            }}</NeFormItemLabel>
            <p class="text-secondary-neutral mb-3 text-sm">
              {{ t('account.two_factor.recovery_codes_description') }}
            </p>
            <ul
              class="grid grid-cols-2 gap-2 font-mono sm:grid-cols-3"
              data-testid="two-factor-recovery-codes"
            >
              <li v-for="code in recoveryCodes" :key="code">{{ code }}</li>
            </ul>
          </div>
          <NeInlineNotification
            v-if="copyFailed"
            kind="error"
            :title="t('account.two_factor.cannot_copy_codes')"
            :description="t('account.two_factor.cannot_copy_codes_description')"
          />
          <NeInlineNotification
            kind="warning"
            :title="t('account.two_factor.codes_warning_title')"
            :description="t('account.two_factor.codes_warning_description')"
          />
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
