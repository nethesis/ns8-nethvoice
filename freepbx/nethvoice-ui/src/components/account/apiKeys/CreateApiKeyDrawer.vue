<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, useTemplateRef, watch, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation, useQueryCache } from '@pinia/colada'
import {
  focusElement,
  NeBadgeV2,
  NeButton,
  NeFormItemLabel,
  NeInlineNotification,
  NeRadioSelection,
  NeSideDrawer,
  NeSkeleton,
  NeStepper,
  NeTextInput,
  type RadioOption,
} from '@nethesis/vue-components'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCheck, faEye, faEyeSlash } from '@fortawesome/free-solid-svg-icons'
import { useFocusReturn } from '@/composables/useFocusReturn'
import { isApiError } from '@/lib/api/errors'
import { usePermissions } from '@/queries/permissions/me'
import type { Focusable } from '@/lib/common'
import {
  API_KEYS_KEY,
  API_KEY_MAX_DAYS,
  API_KEY_NAME_MAX_LENGTH,
  createApiKey,
  emptyApiKeyForm,
  getApiKeyCreateFailure,
  validateApiKeyForm,
  type ApiKeyForm,
  type ApiKeyFormField,
} from '@/lib/account/apiKeys'
import { describeError, useNotificationsStore } from '@/stores/notifications'

const { isShown = false } = defineProps<{ isShown: boolean }>()

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const queryCache = useQueryCache()
const notificationsStore = useNotificationsStore()
const { isReadOnlyAdmin } = usePermissions()

const form = ref<ApiKeyForm>(emptyApiKeyForm())
const validationIssues = ref<Partial<Record<ApiKeyFormField, string>>>({})
const step = ref<'create' | 'secret'>('create')
const token = ref('')
const isKeyRevealed = ref(false)
const copyFailed = ref(false)
const nameRef = useTemplateRef<Focusable>('nameRef')
const modeRef = useTemplateRef<Focusable>('modeRef')
const expiresInDaysRef = useTemplateRef<Focusable>('expiresInDaysRef')
const passwordRef = useTemplateRef<Focusable>('passwordRef')

useFocusReturn(() => isShown)

const fieldRefs: Record<ApiKeyFormField, Readonly<Ref<Focusable | null>>> = {
  name: nameRef,
  mode: modeRef,
  expiresInDays: expiresInDaysRef,
  password: passwordRef,
}

const FIELD_ORDER: ApiKeyFormField[] = ['name', 'mode', 'expiresInDays', 'password']

const modeOptions = computed<RadioOption[]>(() => [
  {
    id: 'read',
    label: t('settings.api_keys.mode_read'),
    description: t('settings.api_keys.mode_read_description'),
  },
  ...(isReadOnlyAdmin.value
    ? []
    : [
        {
          id: 'write',
          label: t('settings.api_keys.mode_write'),
          description: t('settings.api_keys.mode_write_description'),
        },
      ]),
])

const {
  mutateAsync: createMutateAsync,
  isLoading: creating,
  error: createError,
  reset: createReset,
} = useMutation({
  mutation: (apiKeyForm: ApiKeyForm) => createApiKey(apiKeyForm),
  onSuccess(createdToken) {
    token.value = createdToken
  },
  onSettled: () => {
    queryCache.invalidateQueries({ key: [API_KEYS_KEY] })
  },
})

const createFailure = computed(() =>
  createError.value ? getApiKeyCreateFailure(createError.value) : null,
)

const formError = computed(() => {
  const error = createError.value

  if (!error || Object.keys(createFailure.value?.fields ?? {}).length > 0) {
    return ''
  }
  if (createFailure.value?.limit !== null && createFailure.value?.limit !== undefined) {
    return t('settings.api_keys.limit_max_keys_reached', { max: createFailure.value.limit })
  }
  if (isApiError(error) && error.status === 429) {
    return t('settings.api_keys.too_many_attempts_description')
  }
  return describeError(error)
})

const stepNumber = computed(() => (step.value === 'create' ? 1 : 2))

watch(
  () => isShown,
  () => {
    if (!isShown) {
      token.value = ''
      isKeyRevealed.value = false
      return
    }
    createReset()
    validationIssues.value = {}
    form.value = emptyApiKeyForm()
    step.value = 'create'
    token.value = ''
    isKeyRevealed.value = false
    copyFailed.value = false
    focusElement(nameRef)
  },
)

function close() {
  if (creating.value) {
    return
  }
  token.value = ''
  isKeyRevealed.value = false
  emit('close')
}

function focusFirstInvalidField() {
  const field = FIELD_ORDER.find((name) => validationIssues.value[name])

  if (field) {
    focusElement(fieldRefs[field])
  }
}

async function create() {
  createReset()
  validationIssues.value = validateApiKeyForm(form.value) as Partial<
    Record<ApiKeyFormField, string>
  >

  if (Object.keys(validationIssues.value).length > 0) {
    focusFirstInvalidField()
    return
  }
  step.value = 'secret'

  try {
    await createMutateAsync({ ...form.value })
  } catch (error) {
    step.value = 'create'
    validationIssues.value = getApiKeyCreateFailure(error).fields
    focusFirstInvalidField()
  }
}

async function copyAndClose() {
  try {
    await navigator.clipboard.writeText(token.value)
  } catch {
    copyFailed.value = true
    isKeyRevealed.value = true
    return
  }
  close()
  setTimeout(() => {
    notificationsStore.createNotification({
      kind: 'success',
      title: t('settings.api_keys.key_copied'),
      description: t('settings.api_keys.key_copied_description'),
    })
  }, 500)
}
</script>

<template>
  <NeSideDrawer
    :is-shown="isShown"
    :title="t('settings.api_keys.create_api_key')"
    :close-aria-label="t('shell.close_side_drawer')"
    @close="close"
  >
    <form novalidate @submit.prevent="step === 'create' ? create() : copyAndClose()">
      <div class="flex flex-col gap-6">
        <NeStepper :current-step="stepNumber" :total-steps="2" :step-label="t('ne_stepper.step')" />
        <template v-if="step === 'create'">
          <NeTextInput
            ref="nameRef"
            v-model="form.name"
            :label="t('settings.api_keys.name')"
            :helper-text="t('settings.api_keys.name_helper')"
            :invalid-message="
              validationIssues.name
                ? t(validationIssues.name, { max: API_KEY_NAME_MAX_LENGTH })
                : ''
            "
            :disabled="creating"
            @blur="form.name = form.name.trim()"
          />
          <NeRadioSelection
            ref="modeRef"
            v-model="form.mode"
            :label="t('settings.api_keys.mode')"
            :options="modeOptions"
            :invalid-message="validationIssues.mode ? t(validationIssues.mode) : ''"
            :disabled="creating"
          />
          <NeTextInput
            ref="expiresInDaysRef"
            v-model="form.expiresInDays"
            type="number"
            min="1"
            :max="API_KEY_MAX_DAYS"
            :label="t('settings.api_keys.expires_in_days')"
            :helper-text="t('settings.api_keys.expires_in_days_helper')"
            :invalid-message="
              validationIssues.expiresInDays ? t(validationIssues.expiresInDays) : ''
            "
            :disabled="creating"
          />
          <NeTextInput
            ref="passwordRef"
            v-model="form.password"
            is-password
            autocomplete="current-password"
            :label="t('settings.api_keys.account_password')"
            :helper-text="t('settings.api_keys.account_password_helper')"
            :show-password-label="t('ne_text_input.show_password')"
            :hide-password-label="t('ne_text_input.hide_password')"
            :invalid-message="validationIssues.password ? t(validationIssues.password) : ''"
            :disabled="creating"
          />
          <NeInlineNotification
            v-if="formError"
            kind="error"
            :title="t('settings.api_keys.cannot_create')"
            :description="formError"
          />
        </template>
        <template v-else>
          <NeBadgeV2 v-if="!creating && token" kind="green" class="self-start">
            <FontAwesomeIcon :icon="faCheck" class="size-4" aria-hidden="true" />
            {{ t('settings.api_keys.key_created') }}
          </NeBadgeV2>
          <NeSkeleton v-if="creating || !token" :lines="4" />
          <div v-else class="flex flex-col gap-6">
            <div>
              <NeFormItemLabel class="mb-1!">{{
                t('settings.api_keys.your_api_key')
              }}</NeFormItemLabel>
              <div class="font-mono break-all" data-testid="api-key-token">
                {{ isKeyRevealed ? token : '************************' }}
              </div>
              <NeButton
                type="button"
                kind="tertiary"
                size="sm"
                class="mt-2 -ml-2"
                @click="isKeyRevealed = !isKeyRevealed"
              >
                <template #prefix>
                  <FontAwesomeIcon :icon="isKeyRevealed ? faEyeSlash : faEye" aria-hidden="true" />
                </template>
                {{
                  isKeyRevealed ? t('settings.api_keys.hide_key') : t('settings.api_keys.show_key')
                }}
              </NeButton>
            </div>
            <NeInlineNotification
              v-if="copyFailed"
              kind="error"
              :title="t('settings.api_keys.cannot_copy')"
              :description="t('settings.api_keys.cannot_copy_description')"
            />
            <NeInlineNotification
              kind="warning"
              :title="t('settings.api_keys.key_created_warning_title')"
              :description="t('settings.api_keys.key_created_warning_description')"
            />
          </div>
        </template>
      </div>
      <hr class="my-8" />
      <div class="flex justify-end gap-3">
        <NeButton type="button" kind="tertiary" size="lg" :disabled="creating" @click="close">
          {{ step === 'create' ? t('common.cancel') : t('common.close') }}
        </NeButton>
        <NeButton
          v-if="step === 'create'"
          type="submit"
          kind="primary"
          size="lg"
          :disabled="creating"
          :loading="creating"
        >
          {{ t('common.create') }}
        </NeButton>
        <NeButton v-else type="submit" kind="primary" size="lg" :disabled="creating || !token">
          {{ t('settings.api_keys.copy_and_close') }}
        </NeButton>
      </div>
    </form>
  </NeSideDrawer>
</template>
