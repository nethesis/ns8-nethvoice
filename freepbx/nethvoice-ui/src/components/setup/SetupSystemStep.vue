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
  focusElement,
  NeCombobox,
  NeInlineNotification,
  NeModal,
  NeSkeleton,
} from '@nethesis/vue-components'
import SetupStepLayout from './SetupStepLayout.vue'
import SetupPbxTimeZone from './SetupPbxTimeZone.vue'
import LoadError from '@/components/common/LoadError.vue'
import { useSetupNavigation } from '@/composables/useSetupNavigation'
import { usePbxCountries, usePbxLanguages } from '@/queries/settings/system'
import {
  getCountryLabel,
  PBX_LANGUAGES_KEY,
  savePbxLanguage,
  SystemSettingsSchema,
} from '@/lib/settings/system'
import { OUTBOUND_ROUTES_KEY } from '@/lib/routes/outbound'
import { replaceSetupOutboundRoutes } from '@/lib/setup/outboundRoutes'
import { getLanguageName } from '@/lib/setup/summary'
import { saveSetupCountry } from '@/lib/setup/wizard'
import { selectComboboxText } from '@/lib/common'
import { usePbxCountry } from '@/queries/setup/pbxCountry'
import { useSetupStore } from '@/stores/setup'
import { describeError } from '@/stores/notifications'

const { t, locale } = useI18n()
const queryCache = useQueryCache()
const setupStore = useSetupStore()
const { state: languagesState, refetch: refetchLanguages } = usePbxLanguages()
const { state: countriesState, refetch: refetchCountries } = usePbxCountries()
const { advancing, goToNextStep } = useSetupNavigation('system')
const { country: pbxCountry, settled: pbxCountrySettled } = usePbxCountry()

const country = ref('')
const language = ref('')
const isShownReplaceRoutes = ref(false)
const validationIssues = ref<Partial<Record<'country' | 'language', string>>>({})
const countryRef = useTemplateRef<InstanceType<typeof NeCombobox>>('countryRef')
const languageRef = useTemplateRef<InstanceType<typeof NeCombobox>>('languageRef')

const loading = computed(
  () => languagesState.value.status === 'pending' || countriesState.value.status === 'pending',
)

const loadError = computed(() => languagesState.value.error ?? countriesState.value.error)

const hasData = computed(
  () => languagesState.value.data !== undefined && countriesState.value.data !== undefined,
)

const {
  mutateAsync: saveLanguage,
  error: saveLanguageError,
  reset: resetSaveLanguage,
} = useMutation({
  mutation: (newLanguage: string) => savePbxLanguage(newLanguage),
  onSuccess: () =>
    queryCache.invalidateQueries({ key: [PBX_LANGUAGES_KEY] }).catch(() => undefined),
})

const countryOptions = computed(() =>
  (countriesState.value.data ?? [])
    .map((pbxLocale) => ({ id: pbxLocale, label: getCountryLabel(pbxLocale, locale.value) }))
    .sort((a, b) => a.label.localeCompare(b.label)),
)

const languageOptions = computed(() =>
  (languagesState.value.data?.languages ?? []).map((item) => ({
    id: item,
    label: getLanguageName(item, locale.value),
  })),
)

watch(
  () => languagesState.value.data,
  (languages) => {
    if (languages && !language.value) {
      language.value = languages.defaultLanguage
    }
  },
  { immediate: true },
)

watch(
  () => [pbxCountrySettled.value, countriesState.value.data] as const,
  ([settled, countries]) => {
    if (!settled || !countries || country.value) {
      return
    }
    // Without a hint (saved country, routes, time zone or PBX language) the field stays empty.
    country.value = pbxCountry.value
  },
  { immediate: true },
)

function retryLoading() {
  if (languagesState.value.error) {
    refetchLanguages()
  }

  if (countriesState.value.error) {
    refetchCountries()
  }
}

function keepEmptyCountryOnTab(event: KeyboardEvent) {
  const input = event.target

  if (
    event.key === 'Tab' &&
    input instanceof HTMLInputElement &&
    input.value === '' &&
    input.getAttribute('aria-expanded') === 'true'
  ) {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  }
}

function validate(): boolean {
  validationIssues.value = {}
  const result = v.safeParse(SystemSettingsSchema, {
    country: country.value,
    language: language.value,
  })

  if (result.success) {
    return true
  }

  for (const issue of result.issues) {
    const field = issue.path?.[0].key

    if ((field === 'country' || field === 'language') && !validationIssues.value[field]) {
      validationIssues.value[field] = issue.message
    }
  }
  focusElement(validationIssues.value.country ? countryRef : languageRef)
  return false
}

type RoutesChoice = 'ask' | 'replace' | 'keep'

async function applyCountry(routesChoice: RoutesChoice): Promise<boolean> {
  if (country.value !== pbxCountry.value && routesChoice !== 'keep') {
    try {
      const force = routesChoice === 'replace'

      if ((await replaceSetupOutboundRoutes(country.value, { force })) === 'modified') {
        isShownReplaceRoutes.value = true
        return false
      }
    } finally {
      await queryCache.invalidateQueries({ key: [OUTBOUND_ROUTES_KEY] }).catch(() => undefined)
    }
  }
  await saveSetupCountry(country.value)
  return true
}

function continueWithRoutes(routesChoice: RoutesChoice) {
  isShownReplaceRoutes.value = false
  saveAndContinue(routesChoice)
}

function saveAndContinue(routesChoice: RoutesChoice = 'ask') {
  resetSaveLanguage()

  if (!validate()) {
    return
  }

  goToNextStep(async () => {
    if (!(await applyCountry(routesChoice))) {
      return false
    }

    if (language.value !== languagesState.value.data?.defaultLanguage) {
      try {
        await saveLanguage(language.value)
      } catch {
        return false
      }
    }
    setupStore.country = country.value
  })
}
</script>

<template>
  <SetupStepLayout
    step-id="system"
    :title="t('setup.system.title')"
    :description="t('setup.system.description')"
    :next-loading="advancing"
    :next-disabled="loading || !hasData || !pbxCountrySettled"
    @next="saveAndContinue()"
  >
    <SetupPbxTimeZone class="mb-2 w-full max-w-105" />
    <LoadError
      :server-detail="false"
      v-if="loadError"
      :error="loadError"
      :title="t('setup.system.cannot_load_settings')"
      @retry="retryLoading"
    />
    <div v-if="loading" class="flex w-full max-w-105 flex-col gap-8">
      <NeSkeleton :lines="3" />
      <NeSkeleton :lines="3" />
    </div>
    <form
      v-else-if="hasData"
      class="flex w-full max-w-105 flex-col gap-8"
      @submit.prevent="saveAndContinue()"
    >
      <NeCombobox
        ref="countryRef"
        @keydown.capture="keepEmptyCountryOnTab"
        @focusin="selectComboboxText"
        v-model="country"
        :label="t('setup.system.pbx_country')"
        :options="countryOptions"
        :helper-text="t('setup.system.pbx_country_helper')"
        :placeholder="t('ne_combobox.choose')"
        :invalid-message="validationIssues.country ? t(validationIssues.country) : ''"
        :disabled="advancing"
        :no-results-label="t('ne_combobox.no_results')"
        :limited-options-label="t('ne_combobox.limited_options_label')"
        :no-options-label="t('ne_combobox.no_options_label')"
        :selected-label="t('ne_combobox.selected')"
        :user-input-label="t('ne_combobox.user_input_label')"
        :optional-label="t('common.optional')"
      />
      <NeCombobox
        ref="languageRef"
        @focusin="selectComboboxText"
        v-model="language"
        :label="t('setup.system.pbx_language')"
        :options="languageOptions"
        :helper-text="t('setup.system.pbx_language_helper')"
        :placeholder="t('ne_combobox.choose')"
        :invalid-message="validationIssues.language ? t(validationIssues.language) : ''"
        :disabled="advancing"
        :no-results-label="t('ne_combobox.no_results')"
        :limited-options-label="t('ne_combobox.limited_options_label')"
        :no-options-label="t('ne_combobox.no_options_label')"
        :selected-label="t('ne_combobox.selected')"
        :user-input-label="t('ne_combobox.user_input_label')"
        :optional-label="t('common.optional')"
      />
      <NeInlineNotification
        v-if="saveLanguageError"
        kind="error"
        :title="t('settings.cannot_save_language')"
        :description="describeError(saveLanguageError, { serverDetail: false })"
      />
    </form>
    <NeModal
      :visible="isShownReplaceRoutes"
      kind="warning"
      :title="t('setup.system.replace_routes_title')"
      :primary-label="t('setup.system.replace_routes')"
      primary-button-kind="danger"
      :secondary-label="t('setup.system.keep_routes')"
      :cancel-label="t('common.cancel')"
      :close-aria-label="t('common.close')"
      @primary-click="continueWithRoutes('replace')"
      @secondary-click="continueWithRoutes('keep')"
      @close="isShownReplaceRoutes = false"
    >
      {{
        t('setup.system.replace_routes_description', {
          country: getCountryLabel(country, locale),
        })
      }}
    </NeModal>
  </SetupStepLayout>
</template>
