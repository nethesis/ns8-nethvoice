<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faChevronDown, faChevronUp } from '@fortawesome/free-solid-svg-icons'
import { NeToggle } from '@nethesis/vue-components'
import ReadOnlyField from '@/components/common/ReadOnlyField.vue'

const {
  sectionId,
  title,
  description = '',
  disabled = false,
  readOnly = false,
  initiallyExpanded = false,
} = defineProps<{
  sectionId: string
  title: string
  description?: string
  disabled?: boolean
  readOnly?: boolean
  initiallyExpanded?: boolean
}>()

const enabled = defineModel<boolean>({ required: true })

const { t } = useI18n()

const expanded = ref(initiallyExpanded)

watch(enabled, (value) => {
  if (!value) {
    expanded.value = false
  }
})
</script>

<template>
  <section
    class="border-b border-gray-200 pb-4 last-of-type:border-b-0 dark:border-gray-700"
    :data-section="sectionId"
    :aria-labelledby="`profile-section-title-${sectionId}`"
  >
    <div class="flex items-center justify-between gap-4">
      <button
        :id="`profile-section-title-${sectionId}`"
        type="button"
        class="text-primary-neutral flex items-center gap-2 text-left text-lg font-medium"
        :aria-expanded="expanded"
        :aria-controls="`profile-section-${sectionId}`"
        @click="expanded = !expanded"
      >
        <FontAwesomeIcon
          :icon="expanded ? faChevronUp : faChevronDown"
          class="size-4"
          aria-hidden="true"
        />
        {{ title }}
      </button>
      <NeToggle
        v-if="!readOnly"
        v-model="enabled"
        :label="title"
        :disabled="disabled"
        class="[&_label>span:last-child]:sr-only"
      />
    </div>
    <p v-if="description" class="text-tertiary-neutral mt-2 pl-6 text-sm">{{ description }}</p>
    <div v-if="readOnly" class="mt-4 pl-6">
      <ReadOnlyField
        :value="enabled ? t('common.enabled') : t('common.disabled')"
        :label="t('common.status')"
      />
    </div>
    <div v-show="expanded" :id="`profile-section-${sectionId}`" class="mt-4 pl-6">
      <slot />
    </div>
  </section>
</template>
