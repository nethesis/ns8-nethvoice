<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { focusElement, NeInlineNotification, NeModal, NeTextInput } from '@nethesis/vue-components'
import { ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

const {
  visible = false,
  title = '',
  primaryLabel = '',
  deleting = false,
  confirmationMessage = '',
  errorTitle = '',
  errorDescription = '',
  confirmationInput = '',
} = defineProps<{
  visible: boolean
  title: string
  primaryLabel: string
  deleting: boolean
  confirmationMessage?: string
  errorTitle?: string
  errorDescription?: string
  confirmationInput?: string
}>()

const emit = defineEmits<{ close: []; primaryClick: [] }>()

const { t } = useI18n()
const confirmationText = ref('')
const invalidConfirmationText = ref('')
const confirmationTextRef = useTemplateRef<InstanceType<typeof NeTextInput>>('confirmationTextRef')

watch(
  () => visible,
  (isVisible) => {
    if (isVisible) {
      confirmationText.value = ''
      invalidConfirmationText.value = ''
    }
  },
)

function onShow() {
  if (confirmationInput) {
    focusElement(confirmationTextRef)
  }
}

function onPrimaryClick() {
  invalidConfirmationText.value = ''

  if (confirmationInput && confirmationText.value.trim() !== confirmationInput.trim()) {
    invalidConfirmationText.value = t('delete_object_modal.confirmation_text_does_not_match', {
      confirmationText: confirmationInput,
    })
    focusElement(confirmationTextRef)
    return
  }
  emit('primaryClick')
}

function requestClose() {
  if (!deleting) {
    emit('close')
  }
}
</script>

<template>
  <NeModal
    :visible="visible"
    :title="title"
    kind="warning"
    :primary-label="primaryLabel"
    :cancel-label="$t('common.cancel')"
    primary-button-kind="danger"
    :primary-button-disabled="deleting"
    :primary-button-loading="deleting"
    :close-aria-label="$t('common.close')"
    @show="onShow"
    @close="requestClose"
    @primary-click="onPrimaryClick"
  >
    <p v-if="confirmationMessage">{{ confirmationMessage }}</p>
    <slot v-else />
    <NeTextInput
      v-if="confirmationInput"
      ref="confirmationTextRef"
      v-model="confirmationText"
      :label="t('delete_object_modal.type_to_confirm', { confirmationText: confirmationInput })"
      :invalid-message="invalidConfirmationText"
      :disabled="deleting"
      class="mt-5"
      data-testid="delete-confirmation-input"
    />
    <NeInlineNotification
      v-if="errorTitle"
      kind="error"
      :title="errorTitle"
      :description="errorDescription"
      class="mt-4"
    />
  </NeModal>
</template>
