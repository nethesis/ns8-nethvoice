<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import * as v from 'valibot'
import { useMutation, useQueryCache } from '@pinia/colada'
import {
  NeButton,
  NeCombobox,
  NeInlineNotification,
  NeRadioSelection,
  NeSkeleton,
  NeTextInput,
  NeTooltip,
  focusElement,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCircleInfo, faFloppyDisk, faKey } from '@fortawesome/free-solid-svg-icons'
import LoadError from '@/components/common/LoadError.vue'
import ReadOnlyField from '@/components/common/ReadOnlyField.vue'
import PhonePasswordDrawer from './PhonePasswordDrawer.vue'
import { getLanguageLabel } from '@/lib/settings/system'
import type { Focusable } from '@/lib/common'
import {
  DefaultPhoneConfigurationSchema,
  getToneZoneLabel,
  PHONE_DEFAULTS_KEY,
  PHONE_LANGUAGES,
  PHONE_TONE_ZONES,
  saveDefaultPhoneConfiguration,
  withCurrentOption,
  type DefaultPhoneConfiguration,
  type PhoneDefaults,
  type PhonePasswordKind,
  type ProvisioningFrequency,
} from '@/lib/phones/defaults'
import { usePhoneDefaults } from '@/queries/phones/defaults'
import { useSectionReadOnly } from '@/queries/permissions/me'
import { describeError, useNotificationsStore } from '@/stores/notifications'

type ConfigurationField = 'language' | 'toneZone'

const { t, locale } = useI18n()
const queryCache = useQueryCache()
const notificationsStore = useNotificationsStore()
const { state, refetch } = usePhoneDefaults()
const readOnly = useSectionReadOnly('phones')

const language = ref('')
const toneZone = ref('')
const provisioningFrequency = ref<string>('everyday')
const validationIssues = ref<Partial<Record<ConfigurationField, string>>>({})
const passwordDrawerKind = ref<PhonePasswordKind>('admin')
const isShownPasswordDrawer = ref(false)
const appliedDefaults = ref<PhoneDefaults | undefined>()

const fieldRefs = {
  language: useTemplateRef<Focusable>('languageRef'),
  toneZone: useTemplateRef<Focusable>('toneZoneRef'),
}

const comboboxLabels = computed(() => ({
  noResultsLabel: t('ne_combobox.no_results'),
  limitedOptionsLabel: t('ne_combobox.limited_options_label'),
  noOptionsLabel: t('ne_combobox.no_options_label'),
  selectedLabel: t('ne_combobox.selected'),
  userInputLabel: t('ne_combobox.user_input_label'),
  optionalLabel: t('common.optional'),
}))

const languageOptions = computed(() =>
  withCurrentOption(PHONE_LANGUAGES, state.value.data?.language ?? '').map((item) => ({
    id: item,
    label: getLanguageLabel(item),
  })),
)

const toneZoneOptions = computed(() =>
  withCurrentOption(PHONE_TONE_ZONES, state.value.data?.toneZone ?? '').map((item) => ({
    id: item,
    label: getToneZoneLabel(item, locale.value),
  })),
)

const isDirty = computed(() => {
  const defaults = state.value.data

  return (
    !!defaults &&
    (language.value !== defaults.language ||
      toneZone.value !== defaults.toneZone ||
      provisioningFrequency.value !== defaults.provisioningFrequency)
  )
})

const optionLabel = (options: { id: string; label: string }[], id: string) =>
  options.find((option) => option.id === id)?.label ?? id

const frequencyOptions = computed(() => [
  { id: 'everyday', label: t('phones.settings.every_day') },
  { id: 'never', label: t('phones.settings.only_at_startup') },
])

const {
  mutate: saveMutate,
  isLoading: saving,
  reset: saveReset,
  error: saveError,
} = useMutation({
  mutation: (configuration: DefaultPhoneConfiguration) =>
    saveDefaultPhoneConfiguration(configuration),
  onSuccess() {
    notificationsStore.createNotification({
      kind: 'success',
      title: t('phones.settings.default_configuration_saved'),
      description: t('phones.settings.changes_apply_after_provisioning'),
    })
  },
  onSettled() {
    queryCache.invalidateQueries({ key: [PHONE_DEFAULTS_KEY] })
  },
})

const isFormEqualTo = (defaults: PhoneDefaults) =>
  language.value === defaults.language &&
  toneZone.value === defaults.toneZone &&
  provisioningFrequency.value === defaults.provisioningFrequency

watch(
  () => state.value.data,
  (defaults) => {
    if (!defaults || saveError.value) {
      return
    }
    const previous = appliedDefaults.value

    if (previous && !isFormEqualTo(previous) && !isFormEqualTo(defaults)) {
      return
    }
    language.value = defaults.language
    toneZone.value = defaults.toneZone
    provisioningFrequency.value = defaults.provisioningFrequency
    appliedDefaults.value = defaults
  },
  { immediate: true },
)

function save() {
  saveReset()
  validationIssues.value = {}
  const result = v.safeParse(DefaultPhoneConfigurationSchema, {
    language: language.value,
    toneZone: toneZone.value,
    provisioningFrequency: provisioningFrequency.value as ProvisioningFrequency,
  })

  if (result.success) {
    saveMutate(result.output)
    return
  }

  for (const issue of result.issues) {
    const field = issue.path?.[0].key

    if ((field === 'language' || field === 'toneZone') && !validationIssues.value[field]) {
      validationIssues.value[field] = issue.message
    }
  }
  focusElement(validationIssues.value.language ? fieldRefs.language : fieldRefs.toneZone)
}

function showPasswordDrawer(kind: PhonePasswordKind) {
  passwordDrawerKind.value = kind
  isShownPasswordDrawer.value = true
}

const issueMessage = (field: ConfigurationField) => {
  const issue = validationIssues.value[field]
  return issue ? t(issue) : ''
}
</script>

<template>
  <div>
    <LoadError
      v-if="state.status === 'error'"
      :error="state.error"
      :title="$t('phones.settings.cannot_load_settings')"
      :class="state.data ? 'mb-6' : ''"
      @retry="refetch"
    />
    <div v-if="state.status === 'pending'" class="flex max-w-207 flex-col gap-8">
      <NeSkeleton :lines="6" />
      <NeSkeleton :lines="4" />
    </div>
    <div v-else-if="state.data" class="flex max-w-207 flex-col">
      <section
        class="flex flex-col gap-6 border-b border-gray-200 pb-8 lg:flex-row dark:border-gray-700"
      >
        <div class="lg:w-96 lg:shrink-0">
          <h4 class="text-primary-neutral mb-2 text-base font-medium">
            {{ $t('phones.settings.default_configuration') }}
          </h4>
          <p class="text-tertiary-neutral">
            {{ $t('phones.settings.default_configuration_description') }}
          </p>
        </div>
        <form class="flex w-full flex-col gap-6 lg:max-w-105" novalidate @submit.prevent="save">
          <template v-if="readOnly">
            <ReadOnlyField
              :value="optionLabel(languageOptions, language)"
              :label="$t('phones.settings.phone_language')"
            />
            <ReadOnlyField
              :value="optionLabel(toneZoneOptions, toneZone)"
              :label="$t('phones.settings.tone_region')"
            />
            <ReadOnlyField
              :value="optionLabel(frequencyOptions, provisioningFrequency)"
              :label="$t('phones.settings.provisioning_schedule')"
            >
              <template #tooltip>
                <NeTooltip trigger-event="mouseenter focus">
                  <template #trigger>
                    <button type="button" class="inline-flex">
                      <FontAwesomeIcon
                        :icon="faCircleInfo"
                        class="size-4 text-indigo-500 dark:text-indigo-300"
                        aria-hidden="true"
                      />
                      <span class="sr-only">{{
                        $t('phones.settings.provisioning_schedule_info')
                      }}</span>
                    </button>
                  </template>
                  <template #content>
                    {{ $t('phones.settings.provisioning_schedule_info') }}
                  </template>
                </NeTooltip>
              </template>
            </ReadOnlyField>
          </template>
          <template v-else>
            <NeCombobox
              ref="languageRef"
              v-model="language"
              :label="$t('phones.settings.phone_language')"
              :options="languageOptions"
              :placeholder="$t('ne_combobox.choose')"
              :invalid-message="issueMessage('language')"
              :disabled="saving"
              v-bind="comboboxLabels"
            />
            <NeCombobox
              ref="toneZoneRef"
              v-model="toneZone"
              :label="$t('phones.settings.tone_region')"
              :options="toneZoneOptions"
              :placeholder="$t('ne_combobox.choose')"
              :invalid-message="issueMessage('toneZone')"
              :disabled="saving"
              v-bind="comboboxLabels"
            />
            <NeRadioSelection
              v-model="provisioningFrequency"
              :label="$t('phones.settings.provisioning_schedule')"
              :options="frequencyOptions"
              :disabled="saving"
            >
              <template #tooltip>
                <NeTooltip trigger-event="mouseenter focus">
                  <template #trigger>
                    <button type="button" class="inline-flex">
                      <FontAwesomeIcon
                        :icon="faCircleInfo"
                        class="size-4 text-indigo-500 dark:text-indigo-300"
                        aria-hidden="true"
                      />
                      <span class="sr-only">{{
                        $t('phones.settings.provisioning_schedule_info')
                      }}</span>
                    </button>
                  </template>
                  <template #content>
                    {{ $t('phones.settings.provisioning_schedule_info') }}
                  </template>
                </NeTooltip>
              </template>
            </NeRadioSelection>
          </template>
          <NeInlineNotification
            v-if="saveError"
            kind="error"
            :title="$t('phones.settings.cannot_save_settings')"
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
      <section
        v-for="kind in readOnly ? [] : (['admin', 'user'] as const)"
        :key="kind"
        class="flex flex-col gap-6 border-gray-200 py-8 lg:flex-row dark:border-gray-700"
        :class="kind === 'admin' ? 'border-b' : ''"
      >
        <div class="lg:w-96 lg:shrink-0">
          <h4 class="text-primary-neutral mb-2 text-base font-medium">
            {{ $t(`phones.settings.${kind}_password`) }}
          </h4>
          <p class="text-tertiary-neutral">
            {{ $t(`phones.settings.${kind}_password_description`) }}
          </p>
        </div>
        <div class="flex w-full flex-col items-start gap-4 lg:max-w-105">
          <NeTextInput
            :model-value="kind === 'admin' ? state.data.adminPassword : state.data.userPassword"
            :label="$t(`phones.settings.current_${kind}_password`)"
            is-password
            readonly
            autocomplete="off"
            :show-password-label="$t('ne_text_input.show_password')"
            :hide-password-label="$t('ne_text_input.hide_password')"
            class="w-full"
          />
          <NeButton kind="secondary" size="lg" @click="showPasswordDrawer(kind)">
            <template #prefix>
              <FontAwesomeIcon :icon="faKey" class="size-4" aria-hidden="true" />
            </template>
            {{ $t(`phones.settings.change_${kind}_password`) }}
          </NeButton>
        </div>
      </section>
    </div>
    <PhonePasswordDrawer
      :is-shown="isShownPasswordDrawer"
      :kind="passwordDrawerKind"
      @close="isShownPasswordDrawer = false"
    />
  </div>
</template>
