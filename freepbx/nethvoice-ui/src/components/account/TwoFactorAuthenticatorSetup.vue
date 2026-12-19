<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { NeFormItemLabel, NeInlineNotification, NeSkeleton } from '@nethesis/vue-components'
import ClickToCopy from '@/components/common/ClickToCopy.vue'
import type { TwoFactorSetup } from '@/lib/account/twoFactor'
import { describeError } from '@/stores/notifications'

const {
  setup = undefined,
  qrCode = null,
  loading = false,
  error = null,
} = defineProps<{
  setup?: TwoFactorSetup
  qrCode?: { size: number; path: string } | null
  loading?: boolean
  error?: unknown
}>()

const emit = defineEmits<{ retry: [] }>()

const { t } = useI18n()
</script>

<template>
  <NeSkeleton v-if="loading" :lines="6" />
  <NeInlineNotification
    v-else-if="error"
    kind="error"
    :title="t('account.two_factor.cannot_start_setup')"
    :description="describeError(error)"
    :primary-button-label="t('common.retry')"
    @primary-click="emit('retry')"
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
      <NeFormItemLabel class="mb-1!">{{ t('account.two_factor.secret_key') }}</NeFormItemLabel>
      <p class="text-secondary-neutral mb-2 text-sm">
        {{ t('account.two_factor.secret_key_helper') }}
      </p>
      <ClickToCopy class="font-mono wrap-anywhere" :text="setup.key" />
    </div>
  </template>
</template>
