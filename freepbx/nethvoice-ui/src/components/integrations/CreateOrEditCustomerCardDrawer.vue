<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation, useQueryCache } from '@pinia/colada'
import {
  focusElement,
  NeButton,
  NeCombobox,
  NeInlineNotification,
  NeSideDrawer,
  NeTabs,
  NeTextArea,
  NeTextInput,
} from '@nethesis/vue-components'
import ProfilesMultiselect from './ProfilesMultiselect.vue'
import ReadOnlyField from '@/components/common/ReadOnlyField.vue'
import DiscardChangesModal from '@/components/users/DiscardChangesModal.vue'
import { useFocusReturn } from '@/composables/useFocusReturn'
import { useOpenedReadOnly } from '@/composables/useOpenedReadOnly'
import { isApiError } from '@/lib/api/errors'
import type { Focusable } from '@/lib/common'
import { buildCardPreviewDocument } from '@/lib/integrations/cardTemplates'
import {
  buildCustomerCardPayload,
  buildCustomerCardPreviewPayload,
  CALLER_NUMBER_PLACEHOLDER,
  CUSTOMER_CARD_NAME_MAX_LENGTH,
  CUSTOMER_CARDS_KEY,
  type CustomerCard,
  type CustomerCardForm,
  emptyCustomerCardForm,
  getCustomerCardPreviewQueryError,
  isLongPreviewError,
  previewCustomerCard,
  saveCustomerCard,
  toCustomerCardForm,
  toDuplicatedCustomerCardForm,
  validateCustomerCardForm,
} from '@/lib/integrations/customerCards'
import { getDbConnectionTypeLabel } from '@/lib/integrations/dbConnections'
import {
  describeIntegrationError,
  getServerErrorField,
  getServerMessageKey,
} from '@/lib/integrations/errors'
import { PROFILES_KEY } from '@/lib/profiles/profiles'
import type { FieldIssues } from '@/lib/integrations/validation'
import { useProfileOptions } from '@/queries/integrations/lookups'
import {
  useCardTemplates,
  useCustomerCards,
  useDbConnections,
  useDbConnectionStatuses,
  useDbConnectionTypes,
} from '@/queries/integrations/customerCards'
import { usePermissions } from '@/queries/permissions/me'
import { describeError, useNotificationsStore } from '@/stores/notifications'
import { useThemeStore } from '@/stores/theme'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import { editablePlaceholder } from '@/lib/common'

const {
  isShown = false,
  mode = 'create',
  currentCard = undefined,
  readOnly: readOnlyProp = false,
} = defineProps<{
  isShown: boolean
  mode?: 'create' | 'edit' | 'duplicate'
  currentCard: CustomerCard | undefined
  readOnly?: boolean
}>()

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const runtimeConfigStore = useRuntimeConfigStore()
const { isSuperadmin } = usePermissions()
const themeStore = useThemeStore()
const queryCache = useQueryCache()
const notificationsStore = useNotificationsStore()
const { state: profilesState } = useProfileOptions()
const { state: connectionsState } = useDbConnections()
const { state: typesState } = useDbConnectionTypes()
const { getStatus } = useDbConnectionStatuses()
const { state: templatesState } = useCardTemplates()
const { state: cardsState } = useCustomerCards()

const TEST_NUMBER_PATTERN = /^\+?[0-9]*$/

const form = ref<CustomerCardForm>(emptyCustomerCardForm())
const validationIssues = ref<FieldIssues>({})
const testNumber = ref('')
const initialSnapshot = ref('')
const isShownDiscardModal = ref(false)

useFocusReturn(() => isShown)

const readOnly = useOpenedReadOnly(
  () => isShown,
  () => readOnlyProp,
)

const nameRef = useTemplateRef<Focusable>('nameRef')
const connectionRef = useTemplateRef<Focusable>('connectionRef')
const templateRef = useTemplateRef<Focusable>('templateRef')
const profilesRef = useTemplateRef<Focusable>('profilesRef')
const queryRef = useTemplateRef<Focusable>('queryRef')
const testNumberRef = useTemplateRef<Focusable>('testNumberRef')

const fieldRefs: Record<string, Readonly<{ value: Focusable | null }>> = {
  name: nameRef,
  dbConnectionId: connectionRef,
  templateId: templateRef,
  profileIds: profilesRef,
  query: queryRef,
  testNumber: testNumberRef,
}

const editing = computed(() => (mode === 'edit' ? currentCard : undefined))

const profiles = computed(() => profilesState.value.data ?? [])

const isDirty = computed(
  () => !readOnly.value && JSON.stringify(form.value) !== initialSnapshot.value,
)

const usesCallerNumber = computed(() => form.value.query.includes(CALLER_NUMBER_PLACEHOLDER))

const connections = computed(() => connectionsState.value.data ?? [])

const queryLocked = computed(
  () =>
    !isSuperadmin.value &&
    !!connections.value.find((connection) => connection.id === form.value.dbConnectionId)
      ?.pbxServer,
)

function optionLabel(options: { id: string; label: string }[], id: string): string {
  return options.find((option) => option.id === id)?.label ?? (id || t('common.none'))
}

const connectionOptions = computed(() =>
  connections.value
    .filter(
      (connection) =>
        isSuperadmin.value ||
        !connection.pbxServer ||
        (mode === 'edit' && connection.id === currentCard?.dbConnectionId),
    )
    .map((connection) => ({
      id: connection.id,
      label: connection.name,
      description: t('integrations.cards.connection_option_description', {
        address: connection.port ? `${connection.host}:${connection.port}` : connection.host,
        detail:
          getStatus(connection.id) === 'notConnected'
            ? t('integrations.cards.not_connected')
            : getDbConnectionTypeLabel(connection.type, typesState.value.data ?? []),
      }),
    })),
)

const templateOptions = computed(() => {
  const options = (templatesState.value.data ?? []).map((template) => ({
    id: template.id,
    label: template.name,
    description: template.custom
      ? t('integrations.cards.template_custom')
      : t('integrations.cards.template_built_in'),
  }))

  if (currentCard && !options.some((option) => option.id === currentCard.templateId)) {
    options.unshift({
      id: currentCard.templateId,
      label: currentCard.templateName,
      description: t('integrations.cards.template_not_listed'),
    })
  }
  return options
})

const previewDocument = computed(() =>
  previewHtml.value === undefined ? '' : buildCardPreviewDocument(previewHtml.value),
)

const {
  mutate: saveMutate,
  isLoading: saving,
  reset: saveReset,
  error: saveError,
} = useMutation({
  mutation: (cardForm: CustomerCardForm) =>
    saveCustomerCard(buildCustomerCardPayload(cardForm, queryLocked.value), editing.value?.id),
  onError(error) {
    const field = getServerErrorField(error)

    if (field === 'name') {
      validationIssues.value = {
        name: getServerMessageKey(error) || 'integrations.cards.card_name_invalid',
      }
      fieldToFocus.value = 'name'
    }
  },
  onSuccess(_data, cardForm) {
    const edited = !!editing.value

    setTimeout(() => {
      notificationsStore.createNotification({
        kind: 'success',
        title: edited ? t('integrations.cards.card_updated') : t('integrations.cards.card_created'),
        description: t(
          edited
            ? 'integrations.cards.card_updated_description'
            : 'integrations.cards.card_created_description',
          { name: cardForm.name.trim() },
        ),
      })
    }, 500)
    emit('close')
  },
  onSettled: () => {
    queryCache.invalidateQueries({ key: [CUSTOMER_CARDS_KEY] })
    queryCache.invalidateQueries({ key: [PROFILES_KEY] })
  },
})

const {
  mutate: previewMutate,
  isLoading: previewing,
  reset: previewReset,
  error: previewError,
  data: previewHtml,
} = useMutation({
  mutation: ({ cardForm, number }: { cardForm: CustomerCardForm; number: string }) =>
    previewCustomerCard(buildCustomerCardPreviewPayload(cardForm, number)),
})

const busy = computed(() => saving.value || previewing.value)

const fieldToFocus = ref('')

watch(busy, async (isBusy) => {
  if (!isBusy && fieldToFocus.value) {
    await nextTick()
    focusFirstInvalidField([fieldToFocus.value])
    fieldToFocus.value = ''
  }
})

watch(
  () => isShown,
  () => {
    if (!isShown) {
      isShownDiscardModal.value = false
      return
    }
    saveReset()
    previewReset()
    validationIssues.value = {}
    testNumber.value = ''
    form.value = initialForm()
    initialSnapshot.value = JSON.stringify(form.value)
    focusElement(nameRef)
  },
)

watch(
  () => form.value.dbConnectionId,
  (connectionId) => {
    if (queryLocked.value && editing.value && connectionId === editing.value.dbConnectionId) {
      form.value.query = editing.value.query
    }
  },
)

watch(
  () => [form.value.dbConnectionId, form.value.templateId, form.value.query],
  () => {
    if (previewHtml.value !== undefined || previewError.value) {
      previewReset()
    }
  },
)

function initialForm(): CustomerCardForm {
  if (!currentCard) {
    return emptyCustomerCardForm()
  }
  if (mode !== 'duplicate') {
    return toCustomerCardForm(currentCard)
  }
  const duplicated = toDuplicatedCustomerCardForm(
    currentCard,
    t('integrations.cards.copy_name', { name: currentCard.name }),
  )
  const builtIn = connections.value.some(
    (connection) => connection.id === duplicated.dbConnectionId && connection.pbxServer,
  )

  return !isSuperadmin.value && builtIn ? { ...duplicated, dbConnectionId: '' } : duplicated
}

function focusFirstInvalidField(fields: string[]): boolean {
  const firstInvalidField = Object.keys(validationIssues.value).find((field) =>
    fields.includes(field),
  )

  if (firstInvalidField) {
    fieldRefs[firstInvalidField]?.value?.focus()
    return true
  }
  return false
}

function preview() {
  previewReset()
  const previewFields = ['dbConnectionId', 'templateId', 'query', 'testNumber']
  const issues = validateCustomerCardForm(form.value, [])

  if (!TEST_NUMBER_PATTERN.test(testNumber.value.trim())) {
    issues.testNumber = 'integrations.cards.test_number_invalid'
  }
  validationIssues.value = Object.fromEntries(
    Object.entries(issues).filter(([field]) => previewFields.includes(field)),
  )

  if (!focusFirstInvalidField(previewFields)) {
    previewMutate({ cardForm: { ...form.value }, number: testNumber.value })
  }
}

const previewQueryError = computed(() => getCustomerCardPreviewQueryError(previewError.value))

function describePreviewError(error: unknown): string {
  return isApiError(error) && error.status >= 500 && !getServerMessageKey(error)
    ? t('integrations.cards.preview_failed_description')
    : describeIntegrationError(error)
}

function keepDetailsButtonFromSubmitting(event: MouseEvent) {
  if (event.target instanceof Element && event.target.closest('button:not([type])')) {
    event.preventDefault()
  }
}

function requestClose() {
  if (saving.value || isShownDiscardModal.value) {
    return
  }

  if (isDirty.value) {
    isShownDiscardModal.value = true
    return
  }
  emit('close')
}

function discardChanges() {
  isShownDiscardModal.value = false
  emit('close')
}

function save() {
  if (readOnly.value) {
    return
  }
  saveReset()
  validationIssues.value = validateCustomerCardForm(
    form.value,
    (cardsState.value.data ?? []).filter((card) => card.id !== editing.value?.id),
  )

  if (!focusFirstInvalidField(Object.keys(fieldRefs))) {
    saveMutate({ ...form.value })
  }
}
</script>

<template>
  <NeSideDrawer
    :is-shown="isShown"
    :title="
      readOnly
        ? t('common.details_of', { name: form.name })
        : editing
          ? t('integrations.cards.edit_card')
          : t('integrations.cards.create_card')
    "
    :close-aria-label="t('shell.close_side_drawer')"
    @close="requestClose"
  >
    <form novalidate @submit.prevent="save">
      <fieldset class="flex min-w-0 flex-col gap-6">
        <NeTextInput
          ref="nameRef"
          v-model="form.name"
          :label="t('integrations.name')"
          :placeholder="
            editablePlaceholder(readOnly, t('integrations.cards.card_name_placeholder'))
          "
          :helper-text="
            t('integrations.cards.card_name_helper', {
              cti: runtimeConfigStore.config.ctiProductName,
            })
          "
          :invalid-message="
            validationIssues.name
              ? t(validationIssues.name, { max: CUSTOMER_CARD_NAME_MAX_LENGTH })
              : ''
          "
          :disabled="busy"
          :readonly="readOnly"
          @blur="form.name = form.name.trim()"
        />
        <ReadOnlyField
          v-if="readOnly"
          :value="
            connections.find((connection) => connection.id === form.dbConnectionId)?.name ||
            t('common.none')
          "
          :label="t('integrations.database')"
        />
        <NeCombobox
          v-else
          ref="connectionRef"
          v-model="form.dbConnectionId"
          :label="t('integrations.database')"
          :options="connectionOptions"
          :placeholder="t('integrations.cards.choose_database')"
          :invalid-message="
            validationIssues.dbConnectionId ? t(validationIssues.dbConnectionId) : ''
          "
          :disabled="busy || connectionsState.status !== 'success'"
          :no-results-label="t('ne_combobox.no_results')"
          :limited-options-label="t('ne_combobox.limited_options_label')"
          :no-options-label="t('integrations.cards.no_databases')"
          :selected-label="t('ne_combobox.selected')"
          :user-input-label="t('ne_combobox.user_input_label')"
          :optional-label="t('common.optional')"
        />
        <ReadOnlyField
          v-if="readOnly"
          :value="optionLabel(templateOptions, form.templateId)"
          :label="t('integrations.cards.template')"
        />
        <NeCombobox
          v-else
          ref="templateRef"
          v-model="form.templateId"
          :label="t('integrations.cards.template')"
          :options="templateOptions"
          :placeholder="t('integrations.cards.choose_template')"
          :invalid-message="validationIssues.templateId ? t(validationIssues.templateId) : ''"
          :disabled="busy || templatesState.status !== 'success'"
          :no-results-label="t('ne_combobox.no_results')"
          :limited-options-label="t('ne_combobox.limited_options_label')"
          :no-options-label="t('integrations.cards.no_templates')"
          :selected-label="t('ne_combobox.selected')"
          :user-input-label="t('ne_combobox.user_input_label')"
          :optional-label="t('common.optional')"
        />
        <ProfilesMultiselect
          ref="profilesRef"
          v-model="form.profileIds"
          :profiles="profiles"
          :helper-text="
            t('integrations.cards.profiles_helper', {
              cti: runtimeConfigStore.config.ctiProductName,
            })
          "
          :invalid-message="validationIssues.profileIds ? t(validationIssues.profileIds) : ''"
          :disabled="busy"
          :read-only="readOnly"
          :loading="profilesState.status === 'pending'"
        />
        <NeInlineNotification
          v-if="profilesState.status === 'error'"
          kind="error"
          :title="t('integrations.cannot_load_profiles')"
          :description="describeError(profilesState.error)"
        />
        <NeTextArea
          ref="queryRef"
          v-model="form.query"
          :label="t('integrations.query')"
          :rows="7"
          class="[&_textarea]:font-mono"
          :placeholder="
            editablePlaceholder(
              readOnly,
              t('integrations.cards.query_placeholder', {
                query: `SELECT * FROM contacts WHERE phone LIKE '%${CALLER_NUMBER_PLACEHOLDER}'`,
              }),
            )
          "
          :helper-text="
            queryLocked && !readOnly
              ? t('integrations.cards.query_built_in_helper', {
                  brand: runtimeConfigStore.config.brandName,
                })
              : t('integrations.cards.query_helper', { placeholder: CALLER_NUMBER_PLACEHOLDER })
          "
          :invalid-message="validationIssues.query ? t(validationIssues.query) : ''"
          :disabled="busy"
          :readonly="queryLocked || readOnly"
        />
        <NeTextInput
          v-if="usesCallerNumber && !readOnly"
          ref="testNumberRef"
          v-model="testNumber"
          :label="t('integrations.cards.test_number')"
          :helper-text="
            t('integrations.cards.test_number_helper', { placeholder: CALLER_NUMBER_PLACEHOLDER })
          "
          inputmode="tel"
          :invalid-message="validationIssues.testNumber ? t(validationIssues.testNumber) : ''"
          :disabled="busy"
          optional
          :optional-label="t('common.optional')"
          @blur="testNumber = testNumber.trim()"
        />
        <section
          v-if="!readOnly"
          class="flex flex-col gap-4"
          :aria-label="t('integrations.cards.preview')"
        >
          <div>
            <NeButton
              type="button"
              kind="secondary"
              :disabled="busy || queryLocked"
              :loading="previewing"
              @click="preview"
            >
              {{ t('integrations.cards.show_preview') }}
            </NeButton>
          </div>
          <div v-if="previewQueryError !== undefined" @click="keepDetailsButtonFromSubmitting">
            <NeInlineNotification
              kind="error"
              :title="t('integrations.cards.preview_query_failed')"
              :show-details-label="t('common.show_details')"
            >
              <template #description>
                <p>{{ t('integrations.cards.preview_query_failed_description') }}</p>
                <pre
                  v-if="previewQueryError && !isLongPreviewError(previewQueryError)"
                  class="mt-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap"
                  >{{ previewQueryError }}</pre>
              </template>
              <template v-if="isLongPreviewError(previewQueryError)" #details>
                <pre class="font-mono text-xs wrap-anywhere whitespace-pre-wrap">{{
                  previewQueryError
                }}</pre>
              </template>
            </NeInlineNotification>
          </div>
          <NeInlineNotification
            v-else-if="previewError"
            kind="error"
            :title="t('integrations.cards.preview_failed')"
            :description="describePreviewError(previewError)"
          />
          <div v-else-if="previewHtml !== undefined" class="border-secondary rounded-md border p-4">
            <NeTabs
              :tabs="[
                { name: 'card', label: form.name.trim() || t('integrations.cards.customer_card') },
              ]"
              selected="card"
              :sr-tabs-label="
                t('integrations.cards.preview_tabs', {
                  cti: runtimeConfigStore.config.ctiProductName,
                })
              "
              :sr-select-tab-label="t('ne_tabs.select_a_tab')"
              class="mb-4"
            />
            <p v-if="!themeStore.isLight" class="text-tertiary-neutral mb-2 text-sm">
              {{ t('integrations.cards.preview_light_background') }}
            </p>
            <iframe
              :srcdoc="previewDocument"
              sandbox=""
              referrerpolicy="no-referrer"
              :title="
                t('integrations.cards.preview_of', {
                  name: form.name.trim() || t('integrations.cards.customer_card'),
                })
              "
              class="h-80 w-full rounded-md bg-white"
            />
          </div>
        </section>
        <NeInlineNotification
          v-if="saveError && getServerErrorField(saveError) !== 'name'"
          kind="error"
          :title="
            editing
              ? t('integrations.cards.cannot_save_card')
              : t('integrations.cards.cannot_create_card')
          "
          :description="describeIntegrationError(saveError)"
        />
      </fieldset>
      <hr class="my-8" />
      <div class="flex justify-end gap-3">
        <NeButton v-if="readOnly" type="button" kind="primary" size="lg" @click="requestClose">
          {{ t('common.close') }}
        </NeButton>
        <template v-else>
          <NeButton
            type="button"
            kind="tertiary"
            size="lg"
            :disabled="saving"
            @click="requestClose"
          >
            {{ t('common.cancel') }}
          </NeButton>
          <NeButton type="submit" kind="primary" size="lg" :disabled="busy" :loading="saving">
            {{ editing ? t('common.save') : t('common.create') }}
          </NeButton>
        </template>
      </div>
    </form>
  </NeSideDrawer>
  <DiscardChangesModal
    :visible="isShownDiscardModal"
    @close="isShownDiscardModal = false"
    @discard="discardChanges"
  />
</template>
