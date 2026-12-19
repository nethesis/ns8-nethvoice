<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { onMounted, ref, useId, watch } from 'vue'
import { NeToggle } from '@nethesis/vue-components'
import { useI18n } from 'vue-i18n'
import InfoTip from '@/components/agents/InfoTip.vue'
const props = defineProps<{
  modelValue: boolean
  label: string
  tip?: string
  disabled?: boolean
  helperText?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()
const { t } = useI18n()
const root = ref<HTMLElement>()
const helperId = useId()
function name() {
  const input = root.value?.querySelector('input')
  input?.setAttribute('aria-label', props.label)
  if (props.helperText) input?.setAttribute('aria-describedby', helperId)
  else input?.removeAttribute('aria-describedby')
}
onMounted(name)
watch(() => [props.label, props.helperText], name, { flush: 'post' })
</script>
<template>
  <div ref="root">
    <NeToggle
      :model-value="modelValue"
      :top-label="label"
      :label="t(modelValue ? 'common.enabled' : 'common.disabled')"
      :disabled="disabled"
      @update:model-value="emit('update:modelValue', $event)"
    >
      <template v-if="tip" #topTooltip>
        <InfoTip :text="tip" :label="t('agents.agent_editor.more_info', { name: label })" />
      </template>
    </NeToggle>
    <p v-if="helperText" :id="helperId" class="text-tertiary-neutral mt-2 text-sm">
      {{ helperText }}
    </p>
  </div>
</template>
