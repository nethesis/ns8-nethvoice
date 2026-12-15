<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faCircleInfo,
  faCubes,
  faHouse,
  faNetworkWired,
  faRoute,
  faUserGroup,
  type IconDefinition,
} from '@fortawesome/free-solid-svg-icons'
import { faAiSpark, faOfficePhone } from '@nethesis/nethesis-solid-svg-icons'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import * as v from 'valibot'
import { refDebounced } from '@vueuse/core'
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
  NeToggle,
  NeTooltip,
  usePasswordRequirements,
  type NeComboboxOption,
} from '@nethesis/vue-components'
import {
  buildLevelSettings,
  buildNewAdmin,
  getAccessLevel,
  getAdminErrorCode,
  getLevelSections,
  getNewAdminFieldIssue,
  grantAdmin,
  NewAdminAccountSchema,
  SectionsSchema,
  updateAdmin,
  type AdminAccount,
  type AdminControl,
  type AdminSettings,
  type GrantedAccessLevel,
  type NewAdmin,
  type NewAdminField,
} from '@/lib/admins/admins'
import ReadOnlyField from '@/components/common/ReadOnlyField.vue'
import type { Focusable } from '@/lib/common'
import { SECTIONS, type Section } from '@/lib/permissions/permissions'
import { PASSWORD_MIN_LENGTH } from '@/lib/users/createUser'
import { DISPLAY_NAME_MAX_LENGTH, USERNAME_MAX_LENGTH } from '@/lib/users/csv'
import { useFocusReturn } from '@/composables/useFocusReturn'
import {
  useAdminCandidates,
  useAdminControlCache,
  useInvalidateAdmins,
} from '@/queries/admins/admins'
import { describeError, useNotificationsStore } from '@/stores/notifications'

type UserMode = 'existing' | 'new'

type SaveRequest =
  | { kind: 'grant'; newAdmin: NewAdmin }
  | { kind: 'update'; username: string; settings: AdminSettings }

const SEARCH_DELAY = 300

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
  control = undefined,
} = defineProps<{
  isShown: boolean
  currentAdmin: AdminAccount | undefined
  control: AdminControl | undefined
}>()

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const runtimeConfigStore = useRuntimeConfigStore()
const notificationsStore = useNotificationsStore()
const invalidateAdmins = useInvalidateAdmins()
const adminControlCache = useAdminControlCache()

useFocusReturn(() => isShown)

const mode = ref<UserMode>('existing')
const username = ref('')
const search = ref('')
const debouncedSearch = refDebounced(search, SEARCH_DELAY)
const newAccount = ref(emptyAccount())
const level = ref<GrantedAccessLevel>('limited')
const sections = ref<string[]>([])
const twoFactorRequired = ref(true)
const usernameIssue = ref('')
const sectionsIssue = ref('')
const newIssues = ref<Partial<Record<NewAdminField, string>>>({})
const showPasswordErrors = ref(false)
const focusAfterSave = ref<NewAdminField | null>(null)
const isShownUnsavedModal = ref(false)
const initialState = ref('')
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

const isNew = computed(() => !isEdit.value && mode.value === 'new')

const canCreate = computed(() => control?.manageable === true)

const { state: candidatesState, asyncStatus: candidatesStatus } = useAdminCandidates(
  debouncedSearch,
  () => isShown && !isEdit.value && mode.value === 'existing',
)

const settings = computed<AdminSettings>(() =>
  buildLevelSettings(level.value, sections.value, twoFactorRequired.value),
)

const formState = () =>
  JSON.stringify({
    mode: mode.value,
    username: username.value,
    newAccount: newAccount.value,
    level: level.value,
    sections: level.value === 'administrator' ? [] : [...sections.value].sort(),
    twoFactorRequired: twoFactorRequired.value,
  })

const isDirty = computed(() => formState() !== initialState.value)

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

const modeOptions = computed(() => [
  {
    id: 'existing',
    label: t('admin_control.existing_user'),
    description: t('admin_control.existing_user_description'),
  },
  {
    id: 'new',
    label: t('admin_control.new_user'),
    description: t('admin_control.new_user_description'),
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
  (candidatesState.value.data ?? []).map((candidate) => ({
    id: candidate.username,
    label: candidate.displayName || candidate.username,
    description:
      candidate.locked === true
        ? `${candidate.username} · ${t('common.disabled')}`
        : candidate.displayName
          ? candidate.username
          : undefined,
  })),
)

const selectedOption = ref<NeComboboxOption | undefined>()

const accessOptions = computed(() => [
  {
    id: 'administrator',
    label: t('admin_control.full_access'),
    description: t('admin_control.level_administrator_description'),
  },
  {
    id: 'limited',
    label: t('admin_control.selected_sections'),
    description: t('admin_control.level_limited_option_description'),
  },
  {
    id: 'read_only',
    label: t('admin_control.read_only_badge'),
    description: t('admin_control.level_read_only_option_description'),
  },
])

const accessValue = computed({
  get: () => level.value,
  set: (value: string) => {
    level.value = value === 'administrator' || value === 'read_only' ? value : 'limited'
    sectionsIssue.value = ''
  },
})

const SECTION_ICONS: Record<Section, IconDefinition> = {
  dashboard: faHouse,
  users: faUserGroup,
  trunks: faNetworkWired,
  routes: faRoute,
  phones: faOfficePhone,
  agents: faAiSpark,
  integrations: faCubes,
}

const sectionOptions = computed(() =>
  SECTIONS.map((section) => ({
    id: section,
    label: t(`${section}.title`),
    icon: SECTION_ICONS[section],
  })),
)

const comboboxLabels = computed(() => ({
  noResultsLabel: t('admin_control.no_candidates'),
  limitedOptionsLabel: t('ne_combobox.limited_options_label'),
  noOptionsLabel: t('admin_control.no_candidates'),
  selectedLabel: t('ne_combobox.selected'),
  userInputLabel: t('ne_combobox.user_input_label'),
  optionalLabel: t('common.optional'),
}))

const newIssue = (field: NewAdminField) => {
  const key = newIssues.value[field]
  return key ? t(key, ISSUE_PARAMS[key] ?? {}) : ''
}

const { mutate, isLoading, error, reset } = useMutation({
  mutation: (request: SaveRequest) =>
    request.kind === 'grant'
      ? grantAdmin(request.newAdmin)
      : updateAdmin(request.username, request.settings),
  onSuccess(saved, request) {
    const name = request.kind === 'grant' ? request.newAdmin.username : request.username
    const granted = request.kind === 'grant'

    if (saved) {
      adminControlCache.save(saved)
    }

    setTimeout(() => {
      notificationsStore.createNotification({
        kind: 'success',
        title: granted ? t('admin_control.admin_added') : t('admin_control.admin_updated'),
        description: granted
          ? t('admin_control.admin_added_description', { name })
          : t('admin_control.admin_updated_description', { name }),
      })
    }, 500)
    emit('close')
  },
  onError(failure, request) {
    const issue = request.kind === 'grant' && isNew.value ? getNewAdminFieldIssue(failure) : null

    if (issue) {
      newIssues.value = { [issue.field]: issue.message }
      focusAfterSave.value = issue.field
    }
  },
  onSettled: () => invalidateAdmins(),
})

const isErrorShown = computed(
  () => error.value !== null && !(isNew.value && getNewAdminFieldIssue(error.value)),
)

const errorDescription = computed(() => {
  const code = getAdminErrorCode(error.value)
  return code
    ? t(`admin_control.error_${code}`, { brand: runtimeConfigStore.config.brandName })
    : describeError(error.value)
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
    search.value = ''
    selectedOption.value = undefined
    newAccount.value = emptyAccount()
    username.value = currentAdmin?.username ?? ''
    level.value = initialLevel()
    sections.value =
      currentAdmin && level.value !== 'administrator'
        ? getLevelSections(currentAdmin.permissions)
        : []
    twoFactorRequired.value = currentAdmin?.twoFactorRequired ?? true
    initialState.value = formState()
    focusElement(currentAdmin ? accessRef : usernameRef)
  },
)

watch(sections, () => {
  sectionsIssue.value = ''
})

watch(username, (value) => {
  usernameIssue.value = ''
  const option = candidateOptions.value.find((candidate) => candidate.id === value)

  if (option) {
    selectedOption.value = option
  }
})

watch(canCreate, (manageable) => {
  if (!manageable) {
    mode.value = 'existing'
  }
})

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

function initialLevel(): GrantedAccessLevel {
  const current = currentAdmin ? getAccessLevel(currentAdmin) : 'administrator'
  return current === 'superadmin' ? 'administrator' : current
}

function validateSections(): boolean {
  const result = v.safeParse(SectionsSchema, {
    access: level.value === 'administrator' ? 'full' : 'sections',
    sections: sections.value,
  })
  const issue = result.success ? undefined : result.issues[0]
  sectionsIssue.value = issue ? t(issue.message) : ''
  return result.success
}

function validateNewAccount() {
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
  newIssues.value = issues
  return { result, firstInvalid: NEW_FIELDS.find((field) => issues[field]) }
}

function save() {
  reset()
  usernameIssue.value = ''

  if (currentAdmin) {
    if (validateSections()) {
      mutate({ kind: 'update', username: currentAdmin.username, settings: settings.value })
    } else {
      focusElement(sectionsRef)
    }
    return
  }

  if (isNew.value) {
    const { result, firstInvalid } = validateNewAccount()
    const sectionsValid = validateSections()

    if (firstInvalid) {
      focusElement(newFieldRefs[firstInvalid])
    } else if (!sectionsValid) {
      focusElement(sectionsRef)
    } else if (result.success) {
      mutate({
        kind: 'grant',
        newAdmin: buildNewAdmin(result.output.username, settings.value, result.output),
      })
    }
    return
  }

  if (!username.value) {
    usernameIssue.value = t('admin_control.user_required')
  }
  const sectionsValid = validateSections()

  if (usernameIssue.value) {
    focusElement(usernameRef)
  } else if (!sectionsValid) {
    focusElement(sectionsRef)
  } else {
    mutate({ kind: 'grant', newAdmin: buildNewAdmin(username.value, settings.value) })
  }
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
    :title="isEdit ? t('admin_control.edit_admin') : t('admin_control.add_admin')"
    :close-aria-label="t('shell.close_side_drawer')"
    @close="requestClose"
  >
    <form novalidate @submit.prevent="save">
      <div class="space-y-6">
        <div v-if="currentAdmin" class="space-y-6" data-testid="admin-user-name">
          <ReadOnlyField
            v-if="currentAdmin.displayName"
            :value="currentAdmin.displayName"
            :label="t('common.name')"
          />
          <ReadOnlyField :value="currentAdmin.username" :label="t('users.username')" />
        </div>
        <template v-else>
          <NeRadioSelection
            v-if="canCreate"
            v-model="modeValue"
            :label="t('admin_control.account')"
            :options="modeOptions"
            :disabled="isLoading"
            data-testid="admin-user-mode"
          />
          <NeInlineNotification
            v-else-if="control?.reason === 'external'"
            kind="info"
            :title="t('admin_control.external_title')"
            :description="t('admin_control.new_user_unavailable_external')"
            data-testid="admin-new-user-unavailable"
          />
          <NeInlineNotification
            v-else-if="control?.reason === 'unavailable'"
            kind="warning"
            :title="t('admin_control.unavailable_title')"
            :description="t('admin_control.new_user_unavailable')"
            data-testid="admin-new-user-unavailable"
          />
        </template>
        <template v-if="isNew">
          <NeTextInput
            ref="newUsernameRef"
            v-model.trim="newAccount.username"
            :label="t('users.username')"
            :placeholder="t('admin_control.new_username_placeholder')"
            :helper-text="t('admin_control.new_username_helper')"
            :invalid-message="newIssue('username')"
            :disabled="isLoading"
            :maxlength="USERNAME_MAX_LENGTH"
            autocomplete="off"
          />
          <div class="grid gap-6 sm:grid-cols-2 sm:gap-4">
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
          </div>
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
        <template v-else-if="!isEdit">
          <NeCombobox
            ref="usernameRef"
            v-model="username"
            :label="t('admin_control.user')"
            :options="candidateOptions"
            :selected-option="selectedOption"
            :placeholder="t('admin_control.search_user')"
            :helper-text="t('admin_control.user_helper')"
            :invalid-message="usernameIssue"
            :disabled="isLoading"
            :loading-options="candidatesStatus === 'loading'"
            :show-selected-label="false"
            external-filter
            v-bind="comboboxLabels"
            data-testid="admin-user"
            @filter="search = $event"
          />
          <NeInlineNotification
            v-if="candidatesState.status === 'error'"
            kind="error"
            :title="t('admin_control.cannot_load_users')"
            :description="
              getAdminErrorCode(candidatesState.error) === 'domain_unavailable' ||
              getAdminErrorCode(candidatesState.error) === 'provider_error'
                ? t('admin_control.error_domain_unavailable')
                : describeError(candidatesState.error)
            "
            data-testid="admin-candidates-error"
          />
        </template>
        <NeRadioSelection
          ref="accessRef"
          v-model="accessValue"
          :label="t('admin_control.access')"
          :options="accessOptions"
          :disabled="isLoading"
          data-testid="admin-access"
        />
        <NeCheckboxCards
          v-if="level !== 'administrator'"
          ref="sectionsRef"
          v-model="sections"
          :label="t('admin_control.sections')"
          :options="sectionOptions"
          grid-style="grid-cols-1 gap-3 sm:grid-cols-2"
          :invalid-message="sectionsIssue"
          :disabled="isLoading"
        />
        <NeToggle
          v-model="twoFactorRequired"
          role="group"
          :aria-label="t('admin_control.two_factor_mandatory_label')"
          :top-label="t('admin_control.two_factor_mandatory_label')"
          :label="twoFactorRequired ? t('common.enabled') : t('common.disabled')"
          :disabled="isLoading"
          data-testid="admin-two-factor-required"
        >
          <template #topTooltip>
            <NeTooltip trigger-event="mouseenter focus">
              <template #trigger>
                <button
                  type="button"
                  class="inline-flex"
                  :aria-label="t('admin_control.two_factor_info')"
                  data-testid="admin-two-factor-info"
                >
                  <FontAwesomeIcon
                    :icon="faCircleInfo"
                    class="size-4 text-indigo-500 dark:text-indigo-300"
                    aria-hidden="true"
                  />
                </button>
              </template>
              <template #content>{{ t('admin_control.require_two_factor_description') }}</template>
            </NeTooltip>
          </template>
        </NeToggle>
        <NeInlineNotification
          v-if="isErrorShown"
          kind="error"
          :title="
            isEdit ? t('admin_control.cannot_save_admin') : t('admin_control.cannot_add_admin')
          "
          :description="errorDescription"
        />
      </div>
      <hr class="my-8" />
      <div class="flex justify-end gap-3">
        <NeButton kind="tertiary" size="lg" :disabled="isLoading" @click.prevent="requestClose">
          {{ t('common.cancel') }}
        </NeButton>
        <NeButton type="submit" kind="primary" size="lg" :disabled="isLoading" :loading="isLoading">
          {{ isEdit ? t('common.save') : t('admin_control.grant') }}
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
