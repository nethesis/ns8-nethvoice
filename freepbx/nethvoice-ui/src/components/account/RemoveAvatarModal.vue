<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation, useQueryCache } from '@pinia/colada'
import { NeInlineNotification, NeModal } from '@nethesis/vue-components'
import { AVATAR_KEY, deleteAvatar } from '@/lib/account/avatar'
import { describeError, useNotificationsStore } from '@/stores/notifications'

const { visible = false } = defineProps<{ visible?: boolean }>()

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const notificationsStore = useNotificationsStore()
const queryCache = useQueryCache()

const {
  mutate: removePicture,
  isLoading: removing,
  reset: removeReset,
  error: removeError,
} = useMutation({
  mutation: () => deleteAvatar(),
  onSuccess() {
    setTimeout(() => {
      notificationsStore.createNotification({
        kind: 'success',
        title: t('account.profile_picture_removed'),
        description: t('account.profile_picture_removed_description'),
      })
    }, 500)
    emit('close')
  },
  onSettled() {
    queryCache.invalidateQueries({ key: [AVATAR_KEY] })
  },
})

const errorDescription = computed(() => (removeError.value ? describeError(removeError.value) : ''))

function requestClose() {
  if (!removing.value) {
    emit('close')
  }
}
</script>

<template>
  <NeModal
    :visible="visible"
    :title="t('account.remove_picture')"
    kind="warning"
    :primary-label="t('common.remove')"
    :cancel-label="t('common.cancel')"
    primary-button-kind="primary"
    :primary-button-disabled="removing"
    :primary-button-loading="removing"
    :close-aria-label="t('common.close')"
    @show="removeReset"
    @close="requestClose"
    @primary-click="removePicture()"
  >
    <p>{{ t('account.remove_picture_confirmation') }}</p>
    <NeInlineNotification
      v-if="errorDescription"
      kind="error"
      :title="t('account.cannot_remove_picture')"
      :description="errorDescription"
      class="mt-4"
    />
  </NeModal>
</template>
