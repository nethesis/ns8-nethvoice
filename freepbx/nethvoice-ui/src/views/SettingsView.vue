<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation, useQueryCache } from '@pinia/colada'
import {
  focusElement,
  NeButton,
  NeCombobox,
  NeInlineNotification,
  NeLink,
  NeSkeleton,
} from '@nethesis/vue-components'
import { faArrowUpRightFromSquare, faFloppyDisk } from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import FormLayout from '@/components/common/FormLayout.vue'
import LoadError from '@/components/common/LoadError.vue'
import { FREEPBX_ADMIN_URL } from '@/lib/config'
import { getRoutesLocale } from '@/lib/routes/outbound'
import {
  getCountryLabel,
  getLanguageLabel,
  PBX_LANGUAGES_KEY,
  postPbxDefaultLanguage,
} from '@/lib/settings/system'
import { useOutboundRoutes } from '@/queries/routes/outbound'
import { usePbxLanguages } from '@/queries/settings/system'
import { describeError, useNotificationsStore } from '@/stores/notifications'

const { t, locale } = useI18n()
const queryCache = useQueryCache()
const notificationsStore = useNotificationsStore()
const { state: languagesState, refetch: refetchLanguages } = usePbxLanguages()
const { state: routesState, refetch: refetchRoutes } = useOutboundRoutes()

const language = ref('')
const languageIssue = ref('')
const languageRef = useTemplateRef<InstanceType<typeof NeCombobox>>('languageRef')

const languageOptions = computed(() =>
  (languagesState.value.data?.languages ?? []).map((item) => ({
    id: item,
    label: getLanguageLabel(item),
  })),
)

const country = computed(() => getRoutesLocale(routesState.value.data ?? []))

watch(
  () => languagesState.value.data,
  (languages) => {
    if (languages && !language.value) {
      language.value = languages.defaultLanguage
    }
  },
  { immediate: true },
)

const {
  mutate: saveLanguageMutate,
  isLoading: saving,
  reset: saveLanguageReset,
  error: saveLanguageError,
} = useMutation({
  mutation: (newLanguage: string) => postPbxDefaultLanguage(newLanguage),
  onSuccess(_data, newLanguage) {
    notificationsStore.createNotification({
      kind: 'success',
      title: t('settings.language_saved'),
      description: t('settings.language_saved_description', {
        language: getLanguageLabel(newLanguage),
      }),
    })
  },
  onSettled() {
    queryCache.invalidateQueries({ key: [PBX_LANGUAGES_KEY] })
  },
})

const isDirty = computed(
  () => !!languagesState.value.data && language.value !== languagesState.value.data.defaultLanguage,
)

function save() {
  if (!isDirty.value || saving.value) {
    return
  }
  saveLanguageReset()
  languageIssue.value = ''

  if (!language.value) {
    languageIssue.value = t('settings.language_required')
    focusElement(languageRef)
    return
  }
  saveLanguageMutate(language.value)
}
</script>

<template>
  <div>
    <h1 class="text-primary-neutral mb-7 text-2xl font-medium">{{ t('settings.title') }}</h1>
    <div class="mb-8 flex flex-col items-start justify-between gap-6 xl:flex-row">
      <p class="text-tertiary-neutral max-w-2xl">{{ t('settings.description') }}</p>
      <NeLink
        :href="FREEPBX_ADMIN_URL"
        target="_blank"
        rel="noopener noreferrer"
        class="inline-flex shrink-0 items-center gap-2"
      >
        {{ t('settings.advanced_settings') }}
        <FontAwesomeIcon :icon="faArrowUpRightFromSquare" class="size-4" aria-hidden="true" />
        <span class="sr-only">{{ t('common.opens_in_new_tab') }}</span>
      </NeLink>
    </div>
    <form class="max-w-3xl space-y-8" @submit.prevent="save">
      <FormLayout
        :title="t('settings.pbx_language')"
        :description="t('settings.pbx_language_description')"
        small-heading
      >
        <LoadError
          v-if="languagesState.error"
          :class="{ 'mb-6': languagesState.data !== undefined }"
          :error="languagesState.error"
          :title="t('settings.cannot_retrieve_language')"
          @retry="refetchLanguages()"
        />
        <NeSkeleton
          v-if="languagesState.status === 'pending'"
          :lines="2"
          data-testid="pbx-language-skeleton"
        />
        <NeCombobox
          v-else-if="languagesState.data !== undefined"
          ref="languageRef"
          v-model="language"
          :label="t('settings.language')"
          :options="languageOptions"
          :placeholder="t('ne_combobox.choose')"
          :invalid-message="languageIssue"
          :disabled="saving"
          :no-results-label="t('ne_combobox.no_results')"
          :limited-options-label="t('ne_combobox.limited_options_label')"
          :no-options-label="t('ne_combobox.no_options_label')"
          :selected-label="t('ne_combobox.selected')"
          :user-input-label="t('ne_combobox.user_input_label')"
          :optional-label="t('common.optional')"
        />
      </FormLayout>
      <hr class="border-gray-200 dark:border-gray-700" />
      <FormLayout
        :title="t('settings.pbx_country')"
        :description="t('settings.pbx_country_description')"
        small-heading
      >
        <LoadError
          v-if="routesState.error"
          :class="{ 'mb-6': routesState.data !== undefined }"
          :error="routesState.error"
          :title="t('settings.cannot_retrieve_country')"
          @retry="refetchRoutes()"
        />
        <NeSkeleton
          v-if="routesState.status === 'pending'"
          :lines="2"
          data-testid="pbx-country-skeleton"
        />
        <div
          v-else-if="routesState.data !== undefined"
          class="flex flex-col gap-1"
          data-testid="pbx-country"
        >
          <span class="text-primary-neutral text-sm font-medium">{{ t('settings.country') }}</span>
          <span class="text-primary-neutral text-sm">
            {{ country ? getCountryLabel(country, locale) : t('settings.country_not_set') }}
          </span>
          <p v-if="!country" class="text-tertiary-neutral text-sm">
            {{ t('settings.country_not_set_description') }}
          </p>
        </div>
      </FormLayout>
      <hr class="border-gray-200 dark:border-gray-700" />
      <FormLayout>
        <div class="flex flex-col gap-6">
          <NeInlineNotification
            v-if="saveLanguageError"
            kind="error"
            :title="t('settings.cannot_save_language')"
            :description="describeError(saveLanguageError)"
          />
          <div>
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
              {{ t('common.save') }}
            </NeButton>
          </div>
        </div>
      </FormLayout>
    </form>
  </div>
</template>
