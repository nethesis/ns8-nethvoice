<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation } from '@pinia/colada'
import {
  focusElement,
  NeButton,
  NeInlineNotification,
  NePasswordRequirements,
  NeSideDrawer,
  NeTextInput,
  usePasswordRequirements,
  type NePasswordRequirement,
} from '@nethesis/vue-components'
import { useFocusReturn } from '@/composables/useFocusReturn'
import {
  changeOwnPassword,
  getChangeOwnPasswordFailure,
  getChangeOwnPasswordIssues,
  PASSWORD_MIN_LENGTH,
  PASSWORD_RULES,
  type ChangeOwnPasswordField,
  type ChangeOwnPasswordForm,
} from '@/lib/account/password'
import { describeError, useNotificationsStore } from '@/stores/notifications'

const { isShown = false } = defineProps<{ isShown?: boolean }>()

const emit = defineEmits<{ close: [] }>()

useFocusReturn(() => isShown)

const { t } = useI18n()
const notificationsStore = useNotificationsStore()

const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const validationIssues = ref<Partial<Record<ChangeOwnPasswordField, string>>>({})
const showRequirementErrors = ref(false)

const fieldRefs = {
  currentPassword: useTemplateRef<InstanceType<typeof NeTextInput>>('currentPasswordRef'),
  newPassword: useTemplateRef<InstanceType<typeof NeTextInput>>('newPasswordRef'),
  confirmPassword: useTemplateRef<InstanceType<typeof NeTextInput>>('confirmPasswordRef'),
}

const requirementDefinitions = computed<NePasswordRequirement[]>(() =>
  PASSWORD_RULES.map((rule) => ({
    key: rule.key,
    label: t(`account.password_requirements.${rule.key}`, { minLength: PASSWORD_MIN_LENGTH }),
    validate: rule.validate,
  })),
)

const { requirements } = usePasswordRequirements(newPassword, {
  requirements: requirementDefinitions,
})

const {
  mutate: changePasswordMutate,
  isLoading: changing,
  reset: changePasswordReset,
  error: changePasswordError,
} = useMutation({
  mutation: (form: ChangeOwnPasswordForm) => changeOwnPassword(form),
  onSuccess() {
    setTimeout(() => {
      notificationsStore.createNotification({
        kind: 'success',
        title: t('account.password_changed'),
        description: t('account.password_changed_description'),
      })
    }, 500)
    emit('close')
  },
  onError(error) {
    const failure = getChangeOwnPasswordFailure(error)

    if (failure.kind === 'field') {
      validationIssues.value = { [failure.field]: failure.message }
    }
  },
})

watch(
  changing,
  (isChanging) => {
    if (isChanging || !changePasswordError.value) {
      return
    }
    const failure = getChangeOwnPasswordFailure(changePasswordError.value)
    focusElement(fieldRefs[failure.kind === 'field' ? failure.field : 'currentPassword'])
  },
  { flush: 'post' },
)

const mutationErrorDescription = computed(() =>
  changePasswordError.value &&
  getChangeOwnPasswordFailure(changePasswordError.value).kind === 'other'
    ? describeError(changePasswordError.value)
    : '',
)

watch(
  () => isShown,
  (shown) => {
    if (!shown) {
      return
    }
    changePasswordReset()
    currentPassword.value = ''
    newPassword.value = ''
    confirmPassword.value = ''
    validationIssues.value = {}
    showRequirementErrors.value = false
    focusElement(fieldRefs.currentPassword)
  },
)

const getForm = (): ChangeOwnPasswordForm => ({
  currentPassword: currentPassword.value,
  newPassword: newPassword.value,
  confirmPassword: confirmPassword.value,
})

watch([newPassword, confirmPassword], () => {
  if (!showRequirementErrors.value) {
    return
  }
  const issues = getChangeOwnPasswordIssues(getForm())
  validationIssues.value = {
    ...validationIssues.value,
    newPassword: issues.newPassword,
    confirmPassword: issues.confirmPassword,
  }
})

watch(currentPassword, () => {
  if (showRequirementErrors.value) {
    validationIssues.value = {
      ...validationIssues.value,
      currentPassword: getChangeOwnPasswordIssues(getForm()).currentPassword,
    }
  }
})

function submit() {
  changePasswordReset()
  const form = getForm()
  validationIssues.value = getChangeOwnPasswordIssues(form)
  showRequirementErrors.value = true

  const firstInvalidField = (Object.keys(fieldRefs) as ChangeOwnPasswordField[]).find(
    (field) => validationIssues.value[field],
  )

  if (firstInvalidField) {
    focusElement(fieldRefs[firstInvalidField])
    return
  }
  changePasswordMutate(form)
}

function requestClose() {
  if (!changing.value) {
    emit('close')
  }
}

const issueMessage = (field: ChangeOwnPasswordField) => {
  const issue = validationIssues.value[field]
  return issue ? t(issue) : ''
}
</script>

<template>
  <NeSideDrawer
    :is-shown="isShown"
    :title="$t('account.change_password')"
    :close-aria-label="$t('shell.close_side_drawer')"
    @close="requestClose"
  >
    <form novalidate @submit.prevent="submit">
      <div class="flex flex-col gap-6">
        <NeTextInput
          ref="currentPasswordRef"
          v-model="currentPassword"
          is-password
          autocomplete="current-password"
          :label="$t('account.current_password')"
          :invalid-message="issueMessage('currentPassword')"
          :show-password-label="$t('ne_text_input.show_password')"
          :hide-password-label="$t('ne_text_input.hide_password')"
          :disabled="changing"
        />
        <div class="flex flex-col gap-3">
          <NeTextInput
            ref="newPasswordRef"
            v-model="newPassword"
            is-password
            autocomplete="new-password"
            :label="$t('account.new_password')"
            :invalid-message="issueMessage('newPassword')"
            :show-password-label="$t('ne_text_input.show_password')"
            :hide-password-label="$t('ne_text_input.hide_password')"
            :disabled="changing"
          />
          <NePasswordRequirements
            :requirements="requirements"
            :show-errors="showRequirementErrors"
            :met-label="$t('account.password_requirements.requirement_met')"
            :unmet-label="$t('account.password_requirements.requirement_not_met')"
          />
        </div>
        <NeTextInput
          ref="confirmPasswordRef"
          v-model="confirmPassword"
          is-password
          autocomplete="new-password"
          :label="$t('account.confirm_password')"
          :invalid-message="issueMessage('confirmPassword')"
          :show-password-label="$t('ne_text_input.show_password')"
          :hide-password-label="$t('ne_text_input.hide_password')"
          :disabled="changing"
        />
        <NeInlineNotification
          v-if="mutationErrorDescription"
          kind="error"
          :title="$t('account.cannot_change_password')"
          :description="mutationErrorDescription"
        />
      </div>
      <hr class="my-8 border-gray-200 dark:border-gray-700" />
      <div class="flex justify-end gap-6">
        <NeButton kind="tertiary" size="lg" :disabled="changing" @click.prevent="requestClose">
          {{ $t('common.cancel') }}
        </NeButton>
        <NeButton type="submit" kind="primary" size="lg" :disabled="changing" :loading="changing">
          {{ $t('account.change_password') }}
        </NeButton>
      </div>
    </form>
  </NeSideDrawer>
</template>
