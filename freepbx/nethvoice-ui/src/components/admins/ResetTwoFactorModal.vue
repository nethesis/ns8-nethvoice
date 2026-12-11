<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation } from '@pinia/colada'
import { NeInlineNotification, NeModal } from '@nethesis/vue-components'
import { getAdminErrorCode, resetAdminTwoFactor, type AdminAccount } from '@/lib/admins/admins'
import { useFocusReturn } from '@/composables/useFocusReturn'
import { useInvalidateAdmins } from '@/queries/admins/admins'
import { describeError, useNotificationsStore } from '@/stores/notifications'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'

const { visible = false, admin = undefined } = defineProps<{
  visible: boolean
  admin: AdminAccount | undefined
}>()

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const notificationsStore = useNotificationsStore()
const runtimeConfigStore = useRuntimeConfigStore()
const invalidateAdmins = useInvalidateAdmins()

useFocusReturn(() => visible)

const { mutate, isLoading, error, reset } = useMutation({
  mutation: (target: AdminAccount) => resetAdminTwoFactor(target.username),
  onSuccess(_data, target) {
    setTimeout(() => {
      notificationsStore.createNotification({
        kind: 'success',
        title: t('admin_control.two_factor_reset'),
        description: t('admin_control.two_factor_reset_description', { name: target.username }),
      })
    }, 500)
    emit('close')
  },
  onSettled: () => invalidateAdmins(),
})

watch(
  () => visible,
  () => {
    if (visible) {
      reset()
    }
  },
)

function requestClose() {
  if (!isLoading.value) {
    emit('close')
  }
}

function confirmReset() {
  if (admin) {
    mutate(admin)
  }
}
</script>

<template>
  <NeModal
    :visible="visible"
    :title="t('admin_control.reset_two_factor')"
    kind="warning"
    :primary-label="t('admin_control.reset')"
    :cancel-label="t('common.cancel')"
    primary-button-kind="danger"
    :primary-button-disabled="isLoading"
    :primary-button-loading="isLoading"
    :close-aria-label="t('common.close')"
    @close="requestClose"
    @primary-click="confirmReset"
  >
    <p>
      {{
        t(
          admin?.twoFactorRequired
            ? 'admin_control.reset_two_factor_confirmation_required'
            : 'admin_control.reset_two_factor_confirmation',
          {
            name: admin?.displayName || admin?.username || '',
            cti: runtimeConfigStore.config.ctiProductName,
          },
        )
      }}
    </p>
    <NeInlineNotification
      v-if="error"
      kind="error"
      :title="t('admin_control.cannot_reset_two_factor')"
      :description="
        getAdminErrorCode(error)
          ? t(`admin_control.error_${getAdminErrorCode(error)}`, {
              brand: runtimeConfigStore.config.brandName,
            })
          : describeError(error)
      "
      class="mt-4"
    />
  </NeModal>
</template>
