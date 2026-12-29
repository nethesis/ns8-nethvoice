<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NeButton, NeFormItemLabel, NeInlineNotification } from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCircleArrowDown, faCopy } from '@fortawesome/free-solid-svg-icons'
import { RECOVERY_CODES_FILE_NAME } from '@/lib/account/twoFactor'
import { downloadTextFile } from '@/lib/users/csv'
import { useMe } from '@/queries/permissions/me'
import { useNotificationsStore } from '@/stores/notifications'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'

const { codes, copyButton = false } = defineProps<{ codes: string[]; copyButton?: boolean }>()

const { t } = useI18n()
const notificationsStore = useNotificationsStore()
const runtimeConfigStore = useRuntimeConfigStore()
const { state: meState } = useMe()
const copyFailed = defineModel<boolean>('copyFailed', { default: false })

// Only the NethVoice administrator resets the second factor of the others; their own is reset
// from the cluster administration.
const codesWarning = computed(() =>
  t(
    meState.value.data?.administrator
      ? 'account.two_factor.codes_warning_description_administrator'
      : 'account.two_factor.codes_warning_description_admin',
    { brand: runtimeConfigStore.config.brandName },
  ),
)

async function copy() {
  try {
    await navigator.clipboard.writeText(codes.join('\n'))
  } catch {
    copyFailed.value = true
    return
  }
  copyFailed.value = false
  notificationsStore.createNotification({
    kind: 'success',
    title: t('account.two_factor.codes_copied'),
    description: t('account.two_factor.codes_copied_description'),
  })
}

function download() {
  downloadTextFile(RECOVERY_CODES_FILE_NAME, `${codes.join('\n')}\n`, 'text/plain')
}
</script>

<template>
  <div>
    <NeFormItemLabel class="mb-1!">{{ t('account.two_factor.recovery_codes') }}</NeFormItemLabel>
    <p class="text-secondary-neutral mb-3 text-sm">
      {{ t('account.two_factor.recovery_codes_description') }}
    </p>
    <ul
      class="grid grid-cols-2 gap-2 font-mono sm:grid-cols-3"
      data-testid="two-factor-recovery-codes"
    >
      <li v-for="code in codes" :key="code">{{ code }}</li>
    </ul>
    <div class="mt-4 flex flex-wrap gap-3">
      <NeButton v-if="copyButton" type="button" kind="secondary" @click="copy">
        <template #prefix>
          <FontAwesomeIcon :icon="faCopy" class="size-4" aria-hidden="true" />
        </template>
        {{ t('account.two_factor.copy_codes') }}
      </NeButton>
      <NeButton type="button" kind="secondary" @click="download">
        <template #prefix>
          <FontAwesomeIcon :icon="faCircleArrowDown" class="size-4" aria-hidden="true" />
        </template>
        {{ t('account.two_factor.download_codes') }}
      </NeButton>
    </div>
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
    :description="codesWarning"
  />
</template>
