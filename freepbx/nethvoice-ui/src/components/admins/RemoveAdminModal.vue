<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import { useMutation } from '@pinia/colada'
import { NeInlineNotification, NeModal } from '@nethesis/vue-components'
import { getAdminErrorCode, removeAdmin } from '@/lib/admins/admins'
import { useFocusReturn } from '@/composables/useFocusReturn'
import { useAdminControlCache, useInvalidateAdmins } from '@/queries/admins/admins'
import { describeError, useNotificationsStore } from '@/stores/notifications'

type RemovedAdmin = { username: string; displayName?: string; hasExtension?: boolean | null }

const { visible = false, admin = undefined } = defineProps<{
  visible: boolean
  admin: RemovedAdmin | undefined
}>()

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const runtimeConfigStore = useRuntimeConfigStore()
const notificationsStore = useNotificationsStore()
const invalidateAdmins = useInvalidateAdmins()
const adminControlCache = useAdminControlCache()

useFocusReturn(() => visible)

const { mutate, isLoading, error, reset } = useMutation({
  mutation: (target: RemovedAdmin) => removeAdmin(target.username),
  onSuccess(_data, target) {
    adminControlCache.remove(target.username)
    setTimeout(() => {
      notificationsStore.createNotification({
        kind: 'success',
        title: t('admin_control.admin_removed'),
        description: t('admin_control.admin_removed_description', { name: target.username }),
      })
    }, 500)
    emit('close')
  },
  onSettled: () => invalidateAdmins(),
})

const errorDescription = computed(() => {
  const code = getAdminErrorCode(error.value)
  return code
    ? t(`admin_control.error_${code}`, { brand: runtimeConfigStore.config.brandName })
    : describeError(error.value)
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

function confirmRemove() {
  if (admin && !isLoading.value) {
    mutate(admin)
  }
}
</script>

<template>
  <NeModal
    :visible="visible"
    :title="t('admin_control.remove_admin')"
    kind="warning"
    :primary-label="t('admin_control.revoke')"
    :cancel-label="t('common.cancel')"
    primary-button-kind="danger"
    :primary-button-disabled="isLoading"
    :primary-button-loading="isLoading"
    :close-aria-label="t('common.close')"
    @close="requestClose"
    @primary-click="confirmRemove"
  >
    <p>
      {{
        t(
          admin?.hasExtension
            ? 'admin_control.revoke_admin_description'
            : 'admin_control.revoke_admin_description_no_extension',
          {
            name: admin?.displayName || admin?.username || '',
            username: admin?.username ?? '',
            brand: runtimeConfigStore.config.brandName,
          },
        )
      }}
    </p>
    <NeInlineNotification
      v-if="error"
      kind="error"
      :title="t('admin_control.cannot_remove_admin')"
      :description="errorDescription"
      class="mt-4"
    />
  </NeModal>
</template>
