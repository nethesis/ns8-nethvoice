<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation, useQueryCache } from '@pinia/colada'
import {
  NeButton,
  NeInlineNotification,
  NeProgressBar,
  NeSkeleton,
  NeTextInput,
  focusElement,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faFloppyDisk } from '@fortawesome/free-solid-svg-icons'
import LoadError from '@/components/common/LoadError.vue'
import ReadOnlyField from '@/components/common/ReadOnlyField.vue'
import type { Focusable } from '@/lib/common'
import { getFieldErrors } from '@/lib/api/errors'
import {
  getUsagePercent,
  limitToInput,
  parseLimitInput,
  saveTextToSpeechLimits,
  TEXT_TO_SPEECH_LIMIT_MAX,
  TEXT_TO_SPEECH_LIMIT_MIN,
  TEXT_TO_SPEECH_LIMITS_KEY,
  type TextToSpeechLimitField,
  type TextToSpeechLimits,
} from '@/lib/integrations/textToSpeech'
import { useTextToSpeechLimits } from '@/queries/integrations/textToSpeech'
import { useSectionReadOnly } from '@/queries/permissions/me'
import { describeError, useNotificationsStore } from '@/stores/notifications'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'

const FIELDS: TextToSpeechLimitField[] = ['monthlyCharacters', 'userMonthlyCharacters']

// Names of the fields in the errors of the REST API
const API_FIELDS: Record<string, TextToSpeechLimitField> = {
  monthly_characters: 'monthlyCharacters',
  user_monthly_characters: 'userMonthlyCharacters',
}

const { t, n } = useI18n()
const queryCache = useQueryCache()
const notificationsStore = useNotificationsStore()
const runtimeConfigStore = useRuntimeConfigStore()
const { state, refetch } = useTextToSpeechLimits()
const readOnly = useSectionReadOnly('integrations')

const form = ref<Record<TextToSpeechLimitField, string>>({
  monthlyCharacters: '',
  userMonthlyCharacters: '',
})
const validationIssues = ref<Partial<Record<TextToSpeechLimitField, string>>>({})
const appliedLimits = ref<TextToSpeechLimits | undefined>()

const fieldRefs = {
  monthlyCharacters: useTemplateRef<Focusable>('monthlyCharactersRef'),
  userMonthlyCharacters: useTemplateRef<Focusable>('userMonthlyCharactersRef'),
}

// Compares the values, so "05000" or "5,000" equal the limit 5000
const isFieldEqualTo = (field: TextToSpeechLimitField, limit: number | null) => {
  const result = parseLimitInput(form.value[field])
  return result.ok ? result.limit === limit : false
}

const isFormEqualTo = (limits: TextToSpeechLimits) =>
  isFieldEqualTo('monthlyCharacters', limits.monthlyCharacters) &&
  isFieldEqualTo('userMonthlyCharacters', limits.userMonthlyCharacters)

const isDirty = computed(() => !!state.value.data && !isFormEqualTo(state.value.data))

const usagePercent = computed(() => (state.value.data ? getUsagePercent(state.value.data) : null))

const usageText = computed(() => {
  const limits = state.value.data

  if (!limits) {
    return ''
  }
  return limits.monthlyCharacters === null
    ? t(
        'integrations.ai.characters_used',
        { count: n(limits.usedCharacters) },
        limits.usedCharacters,
      )
    : t(
        'integrations.ai.characters_used_of_limit',
        { count: n(limits.usedCharacters), limit: n(limits.monthlyCharacters) },
        limits.monthlyCharacters,
      )
})

const describeLimit = (limit: number | null) =>
  limit === null ? t('integrations.ai.no_limit') : n(limit)

const {
  mutate: saveMutate,
  isLoading: saving,
  reset: saveReset,
  error: saveError,
} = useMutation({
  mutation: (limits: { monthlyCharacters: number | null; userMonthlyCharacters: number | null }) =>
    saveTextToSpeechLimits(limits),
  onSuccess() {
    notificationsStore.createNotification({
      kind: 'success',
      title: t('integrations.ai.limits_updated'),
      description: t('integrations.ai.limits_updated_description'),
    })
  },
  onError(error) {
    // Show the field errors of the REST API next to their fields
    const issues: Partial<Record<TextToSpeechLimitField, string>> = {}

    for (const [key, code] of Object.entries(getFieldErrors(error))) {
      const field = API_FIELDS[key]

      if (field) {
        issues[field] =
          code === 'out_of_range'
            ? 'integrations.ai.limit_out_of_range'
            : 'integrations.ai.limit_invalid'
      }
    }
    validationIssues.value = issues
  },
  onSettled() {
    queryCache.invalidateQueries({ key: [TEXT_TO_SPEECH_LIMITS_KEY] })
  },
})

// The error of the last save no longer applies when the administrator
// brings the fields back to the saved limits
watch(
  () => !!state.value.data && isFormEqualTo(state.value.data),
  (equal) => {
    if (equal && saveError.value) {
      saveReset()
      validationIssues.value = {}
    }
  },
)

const saveErrorShown = computed(
  () => !!saveError.value && Object.keys(validationIssues.value).length === 0,
)

watch(
  () => state.value.data,
  (limits) => {
    if (!limits || saveError.value) {
      return
    }
    const previous = appliedLimits.value

    // Keep the changes the administrator is typing
    if (previous && !isFormEqualTo(previous) && !isFormEqualTo(limits)) {
      return
    }
    form.value = {
      monthlyCharacters: limitToInput(limits.monthlyCharacters),
      userMonthlyCharacters: limitToInput(limits.userMonthlyCharacters),
    }
    appliedLimits.value = limits
  },
  { immediate: true },
)

function save() {
  saveReset()
  validationIssues.value = {}
  const limits = { monthlyCharacters: null, userMonthlyCharacters: null } as Record<
    TextToSpeechLimitField,
    number | null
  >

  for (const field of FIELDS) {
    const result = parseLimitInput(form.value[field])

    if (result.ok) {
      limits[field] = result.limit
    } else {
      validationIssues.value[field] = result.issue
    }
  }

  const firstInvalid = FIELDS.find((field) => validationIssues.value[field])

  if (firstInvalid) {
    focusElement(fieldRefs[firstInvalid])
    return
  }
  saveMutate(limits)
}

const issueMessage = (field: TextToSpeechLimitField) => {
  const issue = validationIssues.value[field]
  return issue
    ? t(issue, { min: n(TEXT_TO_SPEECH_LIMIT_MIN), max: n(TEXT_TO_SPEECH_LIMIT_MAX) })
    : ''
}
</script>

<template>
  <div>
    <LoadError
      v-if="state.status === 'error'"
      :error="state.error"
      :title="$t('integrations.ai.cannot_load_limits')"
      :class="state.data ? 'mb-6' : ''"
      @retry="refetch"
    />
    <div v-if="state.status === 'pending'" class="flex max-w-207 flex-col gap-8">
      <NeSkeleton :lines="6" />
    </div>
    <div v-else-if="state.data" class="flex max-w-207 flex-col">
      <section class="flex flex-col gap-6 lg:flex-row">
        <div class="lg:w-96 lg:shrink-0">
          <h4 class="text-primary-neutral mb-2 text-base font-medium">
            {{ $t('integrations.ai.text_to_speech') }}
          </h4>
          <p class="text-tertiary-neutral">
            {{
              $t('integrations.ai.text_to_speech_description', {
                brand: runtimeConfigStore.config.brandName,
              })
            }}
          </p>
        </div>
        <form class="flex w-full flex-col gap-6 lg:max-w-105" novalidate @submit.prevent="save">
          <div class="flex flex-col gap-2">
            <p class="text-primary-neutral text-sm font-medium">
              {{ $t('integrations.ai.usage_this_month') }}
            </p>
            <!-- NeProgressBar has no progressbar role of its own -->
            <div
              v-if="usagePercent !== null"
              role="progressbar"
              aria-valuemin="0"
              aria-valuemax="100"
              :aria-valuenow="usagePercent"
              :aria-valuetext="usageText"
              :aria-label="$t('integrations.ai.usage_this_month')"
            >
              <NeProgressBar
                :progress="usagePercent"
                size="sm"
                :color="usagePercent >= 100 ? 'rose' : 'primary'"
              />
            </div>
            <p class="text-secondary-neutral text-sm">{{ usageText }}</p>
          </div>
          <template v-if="readOnly">
            <ReadOnlyField
              :value="describeLimit(state.data.monthlyCharacters)"
              :label="$t('integrations.ai.pbx_monthly_limit')"
            />
            <ReadOnlyField
              :value="describeLimit(state.data.userMonthlyCharacters)"
              :label="$t('integrations.ai.user_monthly_limit')"
            />
          </template>
          <template v-else>
            <NeTextInput
              ref="monthlyCharactersRef"
              v-model="form.monthlyCharacters"
              :label="$t('integrations.ai.pbx_monthly_limit')"
              :helper-text="$t('integrations.ai.pbx_monthly_limit_helper')"
              :invalid-message="issueMessage('monthlyCharacters')"
              :disabled="saving"
              inputmode="numeric"
              optional
              :optional-label="$t('common.optional')"
            />
            <NeTextInput
              ref="userMonthlyCharactersRef"
              v-model="form.userMonthlyCharacters"
              :label="$t('integrations.ai.user_monthly_limit')"
              :helper-text="$t('integrations.ai.user_monthly_limit_helper')"
              :invalid-message="issueMessage('userMonthlyCharacters')"
              :disabled="saving"
              inputmode="numeric"
              optional
              :optional-label="$t('common.optional')"
            />
          </template>
          <NeInlineNotification
            v-if="saveErrorShown"
            kind="error"
            :title="$t('integrations.ai.cannot_save_limits')"
            :description="describeError(saveError)"
          />
          <div v-if="!readOnly">
            <NeButton
              type="submit"
              kind="primary"
              size="lg"
              :loading="saving"
              :disabled="saving || !isDirty"
            >
              <template #prefix>
                <FontAwesomeIcon :icon="faFloppyDisk" class="size-4" aria-hidden="true" />
              </template>
              {{ $t('common.save') }}
            </NeButton>
          </div>
        </form>
      </section>
    </div>
  </div>
</template>
