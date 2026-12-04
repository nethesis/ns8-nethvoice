<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import * as v from 'valibot'
import { useMutation } from '@pinia/colada'
import {
  focusElement,
  NeButton,
  NeCheckboxCards,
  NeCombobox,
  NeInlineNotification,
  NeModal,
  NePasswordRequirements,
  NeRadioSelection,
  NeSideDrawer,
  NeTextInput,
  usePasswordRequirements,
  type NeComboboxOption,
} from '@nethesis/vue-components'
import {
  AdminFormSchema,
  buildNewAdmin,
  buildPermissions,
  convertLocalAdmin,
  createAdmin,
  getAdminAccess,
  getAdminCandidates,
  getAdminErrorCode,
  getAdminSections,
  getNewAdminConflict,
  getNewAdminFieldIssue,
  getReadOnlySections,
  isSameAccess,
  NewAdminAccountSchema,
  setAdminPermissions,
  type AdminAccess,
  type AdminAccount,
  type AdminConversion,
  type AdminGrant,
  type AdminPermission,
  type LocalAdmin,
  type NewAdmin,
  type NewAdminField,
} from '@/lib/admins/admins'
import type { Focusable } from '@/lib/common'
import { SECTIONS } from '@/lib/permissions/permissions'
import { PASSWORD_MIN_LENGTH } from '@/lib/users/createUser'
import { DISPLAY_NAME_MAX_LENGTH, USERNAME_MAX_LENGTH } from '@/lib/users/csv'
import { useFocusReturn } from '@/composables/useFocusReturn'
import { useApplyAdminAccess, useInvalidateAdmins } from '@/queries/admins/admins'
import { useInvalidateAccounts, useUserAccounts, useUsersDomain } from '@/queries/users/accounts'
import { useInvalidateUsers } from '@/queries/users/users'
import { useLoginStore } from '@/stores/login'
import { describeError, useNotificationsStore } from '@/stores/notifications'

type UserMode = 'existing' | 'new'

type SaveRequest =
  | { kind: 'existing'; name: string; granted: AdminGrant[]; readOnly: boolean }
  | { kind: 'new'; newAdmin: NewAdmin }
  | { kind: 'convert'; local: string; conversion: AdminConversion }

const NEW_FIELDS: NewAdminField[] = [
  'username',
  'name',
  'surname',
  'password',
  'confirmPassword',
  'email',
]

const ISSUE_PARAMS: Record<string, Record<string, number>> = {
  'users.username_too_long': { max: USERNAME_MAX_LENGTH },
  'users.full_name_too_long': { max: DISPLAY_NAME_MAX_LENGTH },
}

const emptyAccount = (): Record<NewAdminField, string> => ({
  username: '',
  name: '',
  surname: '',
  password: '',
  confirmPassword: '',
  email: '',
})

const {
  isShown = false,
  currentAdmin = undefined,
  localAdmin = undefined,
  admins,
  localAdmins = [],
} = defineProps<{
  isShown: boolean
  currentAdmin: AdminAccount | undefined
  localAdmin?: LocalAdmin
  admins: AdminAccount[]
  localAdmins?: LocalAdmin[]
}>()

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const loginStore = useLoginStore()
const notificationsStore = useNotificationsStore()
const invalidateAdmins = useInvalidateAdmins()
const applyAdminAccess = useApplyAdminAccess()
const invalidateUsers = useInvalidateUsers()
const invalidateAccounts = useInvalidateAccounts()
const { state: accountsState } = useUserAccounts()
const { state: domainState } = useUsersDomain()

useFocusReturn(() => isShown)

const mode = ref<UserMode>('existing')
const username = ref('')
const newAccount = ref(emptyAccount())
const access = ref<AdminAccess>('sections')
const sections = ref<string[]>([])
const usernameIssue = ref('')
const sectionsIssue = ref('')
const newIssues = ref<Partial<Record<NewAdminField, string>>>({})
const showPasswordErrors = ref(false)
const focusAfterSave = ref<NewAdminField | null>(null)
const isShownUnsavedModal = ref(false)
const usernameRef = useTemplateRef<Focusable>('usernameRef')
const accessRef = useTemplateRef<Focusable>('accessRef')
const sectionsRef = useTemplateRef<Focusable>('sectionsRef')
const newUsernameRef = useTemplateRef<Focusable>('newUsernameRef')
const nameRef = useTemplateRef<Focusable>('nameRef')
const surnameRef = useTemplateRef<Focusable>('surnameRef')
const passwordRef = useTemplateRef<Focusable>('passwordRef')
const confirmPasswordRef = useTemplateRef<Focusable>('confirmPasswordRef')
const emailRef = useTemplateRef<Focusable>('emailRef')

const newFieldRefs: Record<NewAdminField, typeof newUsernameRef> = {
  username: newUsernameRef,
  name: nameRef,
  surname: surnameRef,
  password: passwordRef,
  confirmPassword: confirmPasswordRef,
  email: emailRef,
}

const isEdit = computed(() => currentAdmin !== undefined)

const isConvert = computed(() => !isEdit.value && localAdmin !== undefined)

const initialState = ref('')

const formState = () =>
  JSON.stringify({
    mode: mode.value,
    username: username.value,
    newAccount: newAccount.value,
    access: access.value,
    sections: [...sections.value].sort(),
  })

const isNew = computed(() => !isEdit.value && mode.value === 'new')

const domain = computed(() => domainState.value.data)

const newPassword = computed(() => newAccount.value.password)

const { requirements: passwordRequirements } = usePasswordRequirements(newPassword, {
  labels: () => ({
    minLength: t('users.password_rule_min_length', { min: PASSWORD_MIN_LENGTH }),
    uppercase: t('users.password_rule_uppercase'),
    lowercase: t('users.password_rule_lowercase'),
    number: t('users.password_rule_number'),
    specialCharacter: t('users.password_rule_special'),
  }),
})

const newUserUnavailableReason = computed(() => {
  if (domain.value?.manageable !== false) {
    return ''
  }
  return domain.value.reason === 'external'
    ? t('admin_control.new_user_unavailable_external')
    : t('admin_control.new_user_unavailable')
})

const modeOptions = computed(() => [
  {
    id: 'existing',
    label: t('admin_control.existing_user'),
    description: t('admin_control.existing_user_description'),
  },
  {
    id: 'new',
    label: t('admin_control.new_user'),
    description: newUserUnavailableReason.value || t('admin_control.new_user_description'),
    disabled: domain.value?.manageable !== true,
  },
])

const modeValue = computed({
  get: () => mode.value,
  set: (value: string) => {
    mode.value = value === 'new' ? 'new' : 'existing'
    usernameIssue.value = ''
  },
})

const candidateOptions = computed<NeComboboxOption[]>(() =>
  getAdminCandidates(accountsState.value.data ?? [], admins, loginStore.username).map(
    (candidate) => ({
      id: candidate.username,
      label: candidate.username,
      description: candidate.unavailable
        ? t(`admin_control.candidate_${candidate.unavailable}`)
        : candidate.displayName || undefined,
      disabled: candidate.unavailable !== null,
    }),
  ),
)

const selectedOption = computed<NeComboboxOption | undefined>(() =>
  currentAdmin
    ? {
        id: currentAdmin.username,
        label: currentAdmin.username,
        description: currentAdmin.displayName || undefined,
      }
    : undefined,
)

const accessOptions = computed(() => [
  {
    id: 'full',
    label: t('admin_control.full_access'),
    description: t('admin_control.full_access_description'),
  },
  {
    id: 'sections',
    label: t('admin_control.selected_sections'),
    description: t('admin_control.selected_sections_description'),
  },
  {
    id: 'read_only',
    label: t('admin_control.read_only'),
    description: t('admin_control.read_only_description'),
  },
])

const accessValue = computed({
  get: () => access.value,
  set: (value: string) => {
    access.value = value === 'full' || value === 'read_only' ? value : 'sections'
    sectionsIssue.value = ''
  },
})

const isReadOnly = computed(() => access.value === 'read_only')

const sectionOptions = computed(() =>
  SECTIONS.map((section) => ({
    id: section,
    label: t(`${section}.title`),
    description: t(`admin_control.section_description_${section}`),
  })),
)

const comboboxLabels = computed(() => ({
  noResultsLabel: t('ne_combobox.no_results'),
  limitedOptionsLabel: t('ne_combobox.limited_options_label'),
  noOptionsLabel: t('admin_control.no_domain_users'),
  selectedLabel: t('ne_combobox.selected'),
  userInputLabel: t('ne_combobox.user_input_label'),
  optionalLabel: t('common.optional'),
}))

const initialPermissions = computed<AdminPermission[]>(() => currentAdmin?.permissions ?? [])

const permissions = computed(() => buildPermissions(access.value, sections.value))

const isDirty = computed(() => {
  if (!isEdit.value) {
    return formState() !== initialState.value
  }
  return !isSameAccess(
    { permissions: initialPermissions.value, readOnly: currentAdmin?.readOnly ?? false },
    { permissions: permissions.value, readOnly: isReadOnly.value },
  )
})

const drawerTitle = computed(() => {
  if (isEdit.value) {
    return t('admin_control.edit_admin')
  }
  return isConvert.value ? t('admin_control.convert_to_domain_user') : t('admin_control.add_admin')
})

const newIssue = (field: NewAdminField) => {
  const key = newIssues.value[field]
  return key ? t(key, ISSUE_PARAMS[key] ?? {}) : ''
}

const appliedLocally = new WeakSet<SaveRequest>()

const { mutate, isLoading, error, reset } = useMutation({
  mutation: (request: SaveRequest) => {
    if (request.kind === 'convert') {
      return convertLocalAdmin(request.local, request.conversion)
    }
    return request.kind === 'new'
      ? createAdmin(request.newAdmin)
      : setAdminPermissions(request.name, request.granted, request.readOnly)
  },
  onSuccess(_data, request) {
    if (
      request.kind === 'existing' &&
      applyAdminAccess(request.name, request.granted, request.readOnly)
    ) {
      appliedLocally.add(request)
    }
    const added = !isEdit.value
    const name =
      request.kind === 'new'
        ? request.newAdmin.username
        : request.kind === 'convert'
          ? request.conversion.username
          : request.name
    setTimeout(() => {
      if (request.kind === 'convert') {
        notificationsStore.createNotification({
          kind: 'success',
          title: t('admin_control.admin_converted'),
          description: t('admin_control.admin_converted_description', {
            name: request.local,
            user: name,
          }),
        })
        return
      }
      notificationsStore.createNotification({
        kind: 'success',
        title: added ? t('admin_control.admin_added') : t('admin_control.admin_updated'),
        description: added
          ? t('admin_control.admin_added_description', { name })
          : t('admin_control.admin_updated_description', { name }),
      })
    }, 500)
    emit('close')
  },
  onError(failure, request) {
    const isNewAccount =
      request.kind === 'new' || (request.kind === 'convert' && 'password' in request.conversion)
    const issue = isNewAccount ? getNewAdminFieldIssue(failure) : null

    if (issue) {
      newIssues.value = { [issue.field]: issue.message }
      focusAfterSave.value = issue.field
    }
  },
  onSettled: (_data, failure, request) => {
    if (request.kind !== 'existing') {
      void invalidateUsers()
      void invalidateAccounts()
    }
    if (!failure && appliedLocally.delete(request)) {
      return invalidateAccounts()
    }
    return invalidateAdmins()
  },
})

const isErrorShown = computed(
  () => error.value !== null && !(isNew.value && getNewAdminFieldIssue(error.value)),
)

const errorTitle = computed(() => {
  if (isEdit.value) {
    return t('admin_control.cannot_save_admin')
  }
  return isConvert.value
    ? t('admin_control.cannot_convert_admin')
    : t('admin_control.cannot_add_admin')
})

const errorDescription = computed(() => {
  const code = getAdminErrorCode(error.value)
  return code ? t(`admin_control.error_${code}`) : describeError(error.value)
})

watch(isLoading, async (loading) => {
  const field = focusAfterSave.value

  if (loading || field === null) {
    return
  }
  focusAfterSave.value = null
  await nextTick()
  focusElement(newFieldRefs[field])
})

watch(
  () => isShown,
  () => {
    if (!isShown) {
      return
    }
    reset()
    usernameIssue.value = ''
    sectionsIssue.value = ''
    newIssues.value = {}
    showPasswordErrors.value = false
    focusAfterSave.value = null
    isShownUnsavedModal.value = false
    mode.value = 'existing'
    newAccount.value = emptyAccount()
    const source = currentAdmin ?? localAdmin
    username.value = currentAdmin?.username ?? ''
    if (!currentAdmin && localAdmin) {
      newAccount.value.username = localAdmin.username.toLowerCase()
      username.value =
        accountsState.value.data?.find(
          (account) => account.username.toLowerCase() === localAdmin.username.toLowerCase(),
        )?.username ?? ''
    }
    access.value = source ? getAdminAccess(source) : 'sections'
    sections.value = source
      ? source.readOnly
        ? getReadOnlySections(source.permissions)
        : getAdminSections(source.permissions)
      : []
    initialState.value = formState()
    focusElement(currentAdmin ? accessRef : usernameRef)
  },
)

watch(sections, () => {
  sectionsIssue.value = ''
})

watch(
  () => domain.value?.manageable,
  (manageable) => {
    if (manageable !== true) {
      mode.value = 'existing'
    }
  },
)

for (const field of NEW_FIELDS) {
  watch(
    () => newAccount.value[field],
    () => {
      if (newIssues.value[field]) {
        newIssues.value = Object.fromEntries(
          Object.entries(newIssues.value).filter(([key]) => key !== field),
        )
      }
    },
  )
}

function sectionsMessage(): string {
  const result = v.safeParse(AdminFormSchema, {
    username: '-',
    access: access.value,
    sections: sections.value,
  })
  const issue = result.success
    ? undefined
    : result.issues.find((candidate) => candidate.path?.[0]?.key === 'sections')
  return issue ? t(issue.message) : ''
}

function validateNewAdmin(): NewAdmin | null {
  const issues: Partial<Record<NewAdminField, string>> = {}
  const result = v.safeParse(NewAdminAccountSchema, newAccount.value)

  if (!result.success) {
    showPasswordErrors.value = true

    for (const issue of result.issues) {
      const field = NEW_FIELDS.find((candidate) => candidate === issue.path?.[0]?.key)

      if (field && !issues[field]) {
        issues[field] = issue.message
      }
    }
  }

  if (!issues.username) {
    const conflict = getNewAdminConflict(
      newAccount.value.username.trim().toLowerCase(),
      accountsState.value.data ?? [],
      admins,
      localAdmins,
      localAdmin?.username,
    )

    if (conflict) {
      issues.username = conflict
    }
  }
  newIssues.value = issues
  sectionsIssue.value = sectionsMessage()
  const firstInvalid = NEW_FIELDS.find((field) => issues[field])

  if (firstInvalid) {
    focusElement(newFieldRefs[firstInvalid])
    return null
  }

  if (sectionsIssue.value || !result.success) {
    focusElement(sectionsRef)
    return null
  }
  return buildNewAdmin(result.output, permissions.value, isReadOnly.value)
}

function save() {
  reset()
  usernameIssue.value = ''
  sectionsIssue.value = ''

  if (isNew.value) {
    const newAdmin = validateNewAdmin()

    if (newAdmin && isConvert.value && localAdmin) {
      mutate({ kind: 'convert', local: localAdmin.username, conversion: newAdmin })
    } else if (newAdmin) {
      mutate({ kind: 'new', newAdmin })
    }
    return
  }
  const result = v.safeParse(AdminFormSchema, {
    username: username.value,
    access: access.value,
    sections: sections.value,
  })

  if (!result.success) {
    for (const issue of result.issues) {
      const field = issue.path?.[0]?.key

      if (field === 'username' && !usernameIssue.value) {
        usernameIssue.value = t(issue.message)
      } else if (field === 'sections' && !sectionsIssue.value) {
        sectionsIssue.value = t(issue.message)
      }
    }
    focusElement(usernameIssue.value ? usernameRef : sectionsRef)
    return
  }
  if (isConvert.value && localAdmin) {
    mutate({
      kind: 'convert',
      local: localAdmin.username,
      conversion: {
        username: result.output.username,
        permissions: permissions.value,
        ...(isReadOnly.value ? { read_only: true } : {}),
      },
    })
    return
  }
  mutate({
    kind: 'existing',
    name: result.output.username,
    granted: permissions.value,
    readOnly: isReadOnly.value,
  })
}

function requestClose() {
  if (isLoading.value) {
    return
  }

  if (isDirty.value) {
    isShownUnsavedModal.value = true
    return
  }
  emit('close')
}

function discardChanges() {
  isShownUnsavedModal.value = false
  emit('close')
}
</script>

<template>
  <NeSideDrawer
    :is-shown="isShown"
    :title="drawerTitle"
    :close-aria-label="t('shell.close_side_drawer')"
    @close="requestClose"
  >
    <form novalidate @submit.prevent="save">
      <div class="space-y-6">
        <p v-if="isConvert && localAdmin" class="text-secondary-neutral">
          {{ t('admin_control.convert_admin_description', { name: localAdmin.username }) }}
        </p>
        <NeRadioSelection
          v-if="!isEdit"
          v-model="modeValue"
          :label="t('admin_control.account')"
          :options="modeOptions"
          card
          grid-style="grid-cols-1 gap-3 sm:grid-cols-2"
          :disabled="isLoading"
          data-testid="admin-user-mode"
        />
        <template v-if="isNew">
          <NeTextInput
            ref="newUsernameRef"
            v-model.trim="newAccount.username"
            :label="t('users.username')"
            :invalid-message="newIssue('username')"
            :disabled="isLoading"
            :maxlength="USERNAME_MAX_LENGTH"
            autocomplete="off"
          />
          <NeTextInput
            ref="nameRef"
            v-model="newAccount.name"
            :label="t('users.name')"
            :invalid-message="newIssue('name')"
            :disabled="isLoading"
          />
          <NeTextInput
            ref="surnameRef"
            v-model="newAccount.surname"
            :label="t('users.surname')"
            :invalid-message="newIssue('surname')"
            :disabled="isLoading"
          />
          <div class="flex flex-col gap-2">
            <NeTextInput
              ref="passwordRef"
              v-model="newAccount.password"
              is-password
              :label="t('users.password')"
              :invalid-message="newIssue('password')"
              :disabled="isLoading"
              :show-password-label="t('ne_text_input.show_password')"
              :hide-password-label="t('ne_text_input.hide_password')"
              autocomplete="new-password"
            />
            <NePasswordRequirements
              :requirements="passwordRequirements"
              :show-errors="showPasswordErrors"
              :met-label="t('users.password_rule_met')"
              :unmet-label="t('users.password_rule_unmet')"
            />
          </div>
          <NeTextInput
            ref="confirmPasswordRef"
            v-model="newAccount.confirmPassword"
            is-password
            :label="t('users.confirm_password')"
            :invalid-message="newIssue('confirmPassword')"
            :disabled="isLoading"
            :show-password-label="t('ne_text_input.show_password')"
            :hide-password-label="t('ne_text_input.hide_password')"
            autocomplete="new-password"
          />
          <NeTextInput
            ref="emailRef"
            v-model="newAccount.email"
            type="email"
            :label="t('users.email')"
            :placeholder="t('users.email_placeholder')"
            :invalid-message="newIssue('email')"
            optional
            :optional-label="t('common.optional')"
            :disabled="isLoading"
            autocomplete="off"
          />
        </template>
        <template v-else>
          <NeCombobox
            ref="usernameRef"
            v-model="username"
            :label="t('admin_control.user')"
            :options="candidateOptions"
            :selected-option="selectedOption"
            :placeholder="t('admin_control.choose_user')"
            :helper-text="isEdit ? '' : t('admin_control.user_helper')"
            :invalid-message="usernameIssue"
            :disabled="isLoading || isEdit"
            :loading-options="accountsState.status === 'pending'"
            :show-selected-label="false"
            v-bind="comboboxLabels"
            data-testid="admin-user"
          />
          <NeInlineNotification
            v-if="!isEdit && accountsState.status === 'error'"
            kind="error"
            :title="t('admin_control.cannot_load_users')"
            :description="describeError(accountsState.error)"
          />
        </template>
        <NeRadioSelection
          ref="accessRef"
          v-model="accessValue"
          :label="t('admin_control.access')"
          :options="accessOptions"
          card
          grid-style="grid-cols-1 gap-3"
          :disabled="isLoading"
          data-testid="admin-access"
        />
        <NeCheckboxCards
          v-if="access !== 'full'"
          ref="sectionsRef"
          v-model="sections"
          :label="t('admin_control.sections')"
          :options="sectionOptions"
          grid-style="grid-cols-1 gap-3"
          :invalid-message="sectionsIssue"
          :disabled="isLoading"
        />
        <NeInlineNotification
          v-if="isErrorShown"
          kind="error"
          :title="errorTitle"
          :description="errorDescription"
        />
      </div>
      <hr class="my-8" />
      <div class="flex justify-end gap-3">
        <NeButton kind="tertiary" size="lg" :disabled="isLoading" @click.prevent="requestClose">
          {{ t('common.cancel') }}
        </NeButton>
        <NeButton type="submit" kind="primary" size="lg" :disabled="isLoading" :loading="isLoading">
          {{
            isEdit
              ? t('common.save')
              : isConvert
                ? t('admin_control.convert')
                : t('admin_control.grant')
          }}
        </NeButton>
      </div>
    </form>
    <NeModal
      :visible="isShownUnsavedModal"
      :title="t('common.unsaved_changes')"
      kind="warning"
      :primary-label="t('common.discard_changes')"
      primary-button-kind="danger"
      :cancel-label="t('common.keep_editing')"
      :close-aria-label="t('common.close')"
      @close="isShownUnsavedModal = false"
      @primary-click="discardChanges"
    >
      <p>{{ t('common.unsaved_changes_description') }}</p>
    </NeModal>
  </NeSideDrawer>
</template>
