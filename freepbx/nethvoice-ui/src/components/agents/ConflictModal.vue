<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { NeModal } from '@nethesis/vue-components'
import { useI18n } from 'vue-i18n'
defineProps<{ visible: boolean; name: string; saving?: boolean }>()
const emit = defineEmits<{ cancel: []; discard: []; keep: [] }>()
const { t } = useI18n()
</script>
<template>
  <NeModal
    :visible="visible"
    kind="warning"
    :title="t('agents.conflict_dialog.title')"
    :primary-label="t('agents.conflict_dialog.keep')"
    :primary-button-loading="saving"
    :primary-button-disabled="saving"
    :secondary-label="t('agents.conflict_dialog.discard')"
    secondary-button-kind="secondary"
    :secondary-button-disabled="saving"
    :cancel-label="t('common.cancel')"
    :close-aria-label="t('common.close')"
    @primary-click="emit('keep')"
    @secondary-click="emit('discard')"
    @close="emit('cancel')"
    ><p>{{ t('agents.conflict_dialog.description', { name }) }}</p></NeModal
  >
</template>
