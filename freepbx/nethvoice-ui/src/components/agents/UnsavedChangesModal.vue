<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { NeModal } from '@nethesis/vue-components'
import { useI18n } from 'vue-i18n'
defineProps<{
  visible: boolean
  description: string
  saving?: boolean
  noDraft?: boolean
}>()
const emit = defineEmits<{ cancel: []; discard: []; save: [] }>()
const { t } = useI18n()
</script>
<template>
  <NeModal
    :visible="visible"
    kind="info"
    :title="t('agents.unsaved_dialog.title')"
    :primary-label="noDraft ? t('agents.unsaved_dialog.discard') : t('agents.save_draft')"
    :primary-button-kind="noDraft ? 'danger' : 'primary'"
    :primary-button-loading="saving"
    :primary-button-disabled="saving"
    :secondary-label="noDraft ? undefined : t('agents.unsaved_dialog.discard')"
    secondary-button-kind="secondary"
    :secondary-button-disabled="saving"
    :cancel-label="t('common.cancel')"
    :close-aria-label="t('common.close')"
    @primary-click="noDraft ? emit('discard') : emit('save')"
    @secondary-click="emit('discard')"
    @close="emit('cancel')"
    ><p>
      {{ noDraft ? t('agents.unsaved_dialog.no_draft_help') : description }}
    </p></NeModal
  >
</template>
