<!--
  Copyright (C) 2026 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->

<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import * as v from 'valibot'
import { useMutation, useQueryCache } from '@pinia/colada'
import {
  NeButton,
  NeCombobox,
  NeFormItemLabel,
  NeInlineNotification,
  NePasswordRequirements,
  NeSideDrawer,
  NeSkeleton,
  NeTextInput,
  NeToggle,
  focusElement,
  usePasswordRequirements,
  type NeMultiselectComboboxOption,
} from '@nethesis/vue-components'
import MultiselectWithSelectAll from '@/components/common/MultiselectWithSelectAll.vue'
import ReadOnlyField from '@/components/common/ReadOnlyField.vue'
import DiscardChangesModal from '@/components/users/DiscardChangesModal.vue'
import UserPhonesField from '@/components/users/UserPhonesField.vue'
import { isApiError } from '@/lib/api/errors'
import { PHONES_KEY } from '@/lib/phones/phones'
import { editablePlaceholder, focusUnlessFocusedWithin } from '@/lib/common'
import {
  EmailSchema,
  getAccountChanges,
  getAccountErrorCode,
  isAccountMissing,
  splitDisplayName,
  updateAccount,
  type AccountChanges,
  type AccountRestriction,
  type UserAccount,
} from '@/lib/users/accounts'
import {
  DISPLAY_NAME_MAX_LENGTH,
  hasControlCharacters,
  isCsvImportError,
  isValueTooLongFailure,
  USERNAME_MAX_LENGTH,
} from '@/lib/users/csv'
import {
  createUser,
  CreatedUserNotFoundError,
  getFullName,
  getNewUserConflicts,
  isUserExistsFailure,
  needsExtensionForAccount,
  NewUserSchema,
  PASSWORD_MIN_LENGTH,
  type NewUserField,
} from '@/lib/users/createUser'
import {
  findBaseProfile,
  isDirectoryPartAvailable,
  type UserRow,
  type UsersDirectory,
} from '@/lib/users/directory'
import {
  EXTENSION_ISSUE_MESSAGES,
  getExtensionErrorKind,
  isChangingExtension,
  isRemovingExtension,
  isValidExtension,
} from '@/lib/users/extensions'
import {
  getAssignedPhoneMacs,
  getMaxPhones,
  getPhoneLabel,
  getPhonesWithoutMac,
  PhoneChangeError,
} from '@/lib/users/userPhones'
import { describeImportProblems } from '@/lib/users/importErrors'
import {
  applyUserSettingsSteps,
  getUserSettings,
  MOBILE_MAX_LENGTH,
  planUserSettingsUpdate,
  UserSettingsSchema,
  UserSettingsStepError,
  type UserSettings,
  type UserSettingsStep,
} from '@/lib/users/userSettings'
import {
  findUserByExtension,
  SOFTWARE_DEVICE_TYPES,
  type SoftwareDeviceType,
  type User,
} from '@/lib/users/users'
import { usePermissions } from '@/queries/permissions/me'
import { useInvalidateAccounts } from '@/queries/users/accounts'
import { useUserLimits } from '@/queries/users/userLimits'
import { useInvalidateUsers } from '@/queries/users/users'
import { describeError, useNotificationsStore } from '@/stores/notifications'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import { useFocusReturn } from '@/composables/useFocusReturn'
import { useOpenedReadOnly } from '@/composables/useOpenedReadOnly'

type Field = NewUserField | 'profileId' | 'email'

class AccountSaveError extends Error {
  constructor(readonly original: unknown) {
    super('account')
    this.name = 'AccountSaveError'
  }
}

const {
  isShown = false,
  user = undefined,
  users,
  directory,
  variant = 'admin',
  reservedExtensions = [],
  account = undefined,
  accountsManageable = false,
  accountRestriction = null,
  accountsLoading = false,
  creationBlocked = '',
  readOnly: readOnlyProp = false,
} = defineProps<{
  isShown: boolean
  user?: UserRow
  users: User[]
  directory: UsersDirectory
  variant?: 'admin' | 'setup'
  reservedExtensions?: string[]
  account?: UserAccount
  accountsManageable?: boolean
  accountRestriction?: AccountRestriction | null
  accountsLoading?: boolean
  creationBlocked?: string
  readOnly?: boolean
}>()

const emit = defineEmits<{ close: [] }>()

useFocusReturn(() => isShown)

const readOnly = useOpenedReadOnly(
  () => isShown,
  () => readOnlyProp,
)

const { t } = useI18n()
const runtimeConfigStore = useRuntimeConfigStore()
const notificationsStore = useNotificationsStore()
const invalidateUsers = useInvalidateUsers()
const invalidateAccounts = useInvalidateAccounts()
const queryCache = useQueryCache()
const { state: limitsState } = useUserLimits()
const { isSuperadmin } = usePermissions()

const isEdit = computed(() => user !== undefined)
const isSetup = computed(() => variant === 'setup')
const showPhones = computed(() => !isSetup.value)
const showAccount = computed(() => !isSetup.value)
const accountsPending = computed(() => showAccount.value && accountsLoading)
const accountEditable = computed(() => showAccount.value && accountsManageable)
const identityLocked = computed(
  () =>
    !accountEditable.value ||
    (isEdit.value && accountRestriction !== null && accountRestriction !== 'own_account'),
)
const isCreationBlocked = computed(() => !isEdit.value && !isSetup.value && creationBlocked !== '')

const phonesField = useTemplateRef<InstanceType<typeof UserPhonesField>>('phonesField')

const username = ref('')
const name = ref('')
const surname = ref('')
const password = ref('')
const confirmPassword = ref('')
const email = ref('')
const accountEnabled = ref(true)
const initialAccount = ref({ displayName: '', mail: '', locked: false })
const accountSaved = ref(false)
const accountSynchronized = ref<boolean | null>(null)
const extension = ref('')
const mobile = ref('')
const voicemail = ref(false)
const profileId = ref('')
const groups = ref<NeMultiselectComboboxOption[]>([])
const devices = ref<NeMultiselectComboboxOption[]>([])
const phoneMacs = ref<string[]>([])
const validationIssues = ref<Partial<Record<Field, string>>>({})
const showPasswordErrors = ref(false)
const initialIdentitySnapshot = ref('')
const initialSnapshot = ref('')
const isShownDiscardModal = ref(false)
const focusAfterSave = ref<
  'error' | 'username' | 'extension' | 'email' | 'name' | 'surname' | null
>(null)
const createdAccountError = ref<unknown>(null)
const createdPhonesError = ref<unknown>(null)
const errorRef = useTemplateRef<HTMLElement>('errorRef')
const formRef = useTemplateRef<HTMLFormElement>('formRef')

const usernameRef = useTemplateRef<{ focus(): void }>('usernameRef')
const nameRef = useTemplateRef<{ focus(): void }>('nameRef')
const surnameRef = useTemplateRef<{ focus(): void }>('surnameRef')
const emailRef = useTemplateRef<{ focus(): void }>('emailRef')
const passwordRef = useTemplateRef<{ focus(): void }>('passwordRef')
const confirmPasswordRef = useTemplateRef<{ focus(): void }>('confirmPasswordRef')
const extensionRef = useTemplateRef<{ focus(): void }>('extensionRef')
const mobileRef = useTemplateRef<{ focus(): void }>('mobileRef')
const profileRef = useTemplateRef<{ focus(): void }>('profileRef')

const fieldRefs: Record<Field, typeof usernameRef> = {
  username: usernameRef,
  name: nameRef,
  surname: surnameRef,
  email: emailRef,
  password: passwordRef,
  confirmPassword: confirmPasswordRef,
  extension: extensionRef,
  mobile: mobileRef,
  profileId: profileRef,
}

const ISSUE_PARAMS: Record<string, Record<string, number>> = {
  'users.username_too_long': { max: USERNAME_MAX_LENGTH },
  'users.full_name_too_long': { max: DISPLAY_NAME_MAX_LENGTH },
  'users.mobile_too_long': { max: MOBILE_MAX_LENGTH },
}

const { requirements: passwordRequirements } = usePasswordRequirements(password, {
  labels: () => ({
    minLength: t('users.password_rule_min_length', { min: PASSWORD_MIN_LENGTH }),
    uppercase: t('users.password_rule_uppercase'),
    lowercase: t('users.password_rule_lowercase'),
    number: t('users.password_rule_number'),
    specialCharacter: t('users.password_rule_special'),
  }),
})

const deviceOptions = computed<NeMultiselectComboboxOption[]>(() =>
  SOFTWARE_DEVICE_TYPES.map((device) => ({ id: device, label: t(`users.device_${device}`) })),
)

const groupOptions = computed<NeMultiselectComboboxOption[]>(() =>
  directory.groups.map((group) => ({ id: String(group.id), label: group.name })),
)

const profileOptions = computed(() =>
  directory.profiles.map((profile) => ({ id: String(profile.id), label: profile.name })),
)

const profileLabel = computed(
  () =>
    profileOptions.value.find((option) => option.id === profileId.value)?.label || t('common.none'),
)

const savedExtension = computed(() => user?.mainExtension ?? '')

const groupsAvailable = computed(() => isDirectoryPartAvailable(directory, 'groups'))
const profilesAvailable = computed(() => isDirectoryPartAvailable(directory, 'profiles'))
const voicemailAvailable = computed(() => isDirectoryPartAvailable(directory, 'voicemails'))
const mobileAvailable = computed(() => isDirectoryPartAvailable(directory, 'mobiles'))

const phonesWithoutMac = computed(() => (user ? getPhonesWithoutMac(user.physicalPhones) : []))

const effectiveExtension = computed(() =>
  isSetup.value ? savedExtension.value : extension.value.trim(),
)

const needsSavedExtension = computed(() => isSetup.value && savedExtension.value === '')

const otherDevicesCount = computed(
  () =>
    devices.value.length +
    phonesWithoutMac.value.length +
    (user?.devices.filter(
      (device) =>
        device.type !== 'physical' &&
        device.type !== 'temporaryphysical' &&
        !SOFTWARE_DEVICE_TYPES.some((type) => type === device.type),
    ).length ?? 0),
)

const title = computed(() =>
  readOnly.value
    ? t('common.details_of', { name: user?.username ?? '' })
    : isEdit.value
      ? t('users.edit_user_name', { name: user?.username ?? '' })
      : t('users.create_user'),
)

const toDeviceTypes = (options: NeMultiselectComboboxOption[]): SoftwareDeviceType[] =>
  SOFTWARE_DEVICE_TYPES.filter((type) => options.some((option) => option.id === type))

const nextSettings = (): UserSettings => ({
  extension: effectiveExtension.value,
  mobile: mobile.value,
  voicemail: voicemail.value,
  profileId: profileId.value ? Number(profileId.value) : null,
  groupIds: groups.value.map((group) => Number(group.id)),
  devices: toDeviceTypes(devices.value),
})

const currentDisplayName = () => getFullName({ name: name.value, surname: surname.value })

const NAME_CONTROL_CHARACTERS = 'users.name_control_characters'

const nameFieldWithControlCharacters = (): 'name' | 'surname' | null =>
  hasControlCharacters(name.value.trim())
    ? 'name'
    : hasControlCharacters(surname.value.trim())
      ? 'surname'
      : null

const statusLocked = computed(() => accountRestriction !== null && isEdit.value)

const accountChanges = (): AccountChanges =>
  getAccountChanges(initialAccount.value, {
    displayName: currentDisplayName(),
    mail: email.value,
    locked: statusLocked.value ? initialAccount.value.locked : !accountEnabled.value,
  })

const saveAccount = async (username: string, changes: AccountChanges) => {
  if (Object.keys(changes).length === 0) {
    return
  }
  try {
    accountSynchronized.value = await updateAccount(username, changes)
  } catch (error) {
    throw new AccountSaveError(error)
  }
  accountSaved.value = true
}

const identitySnapshot = () =>
  JSON.stringify([name.value, surname.value, email.value.trim(), accountEnabled.value])

const formSnapshot = () =>
  JSON.stringify([
    username.value,
    password.value,
    confirmPassword.value,
    extension.value.trim(),
    mobile.value,
    voicemail.value,
    profileId.value,
    groups.value.map((group) => group.id),
    devices.value.map((device) => device.id),
    phoneMacs.value,
  ])

const isDirty = computed(
  () =>
    !readOnly.value &&
    (identitySnapshot() !== initialIdentitySnapshot.value ||
      formSnapshot() !== initialSnapshot.value),
)

const loadIdentity = (current: UserRow) => {
  const fullName = splitDisplayName(account?.displayName || current.displayName)
  name.value = fullName.name
  surname.value = fullName.surname
  email.value = account ? account.mail : current.email
  accountEnabled.value = account?.locked !== true
  initialAccount.value = {
    displayName: currentDisplayName(),
    mail: email.value,
    locked: !accountEnabled.value,
  }
  initialIdentitySnapshot.value = identitySnapshot()
}

watch(
  () => isShown,
  (shown) => {
    if (!shown) {
      isShownDiscardModal.value = false
      return
    }
    reset()
    focusAfterSave.value = null
    showPasswordErrors.value = false
    password.value = ''
    confirmPassword.value = ''
    accountSaved.value = false
    accountSynchronized.value = null

    if (user) {
      loadIdentity(user)
      const settings = getUserSettings(user)
      extension.value = settings.extension
      mobile.value = settings.mobile
      voicemail.value = settings.voicemail
      profileId.value = settings.profileId === null ? '' : String(settings.profileId)
      groups.value = groupOptions.value.filter((option) =>
        settings.groupIds.includes(Number(option.id)),
      )
      devices.value = deviceOptions.value.filter((option) =>
        settings.devices.some((device) => device === option.id),
      )
      phoneMacs.value = getAssignedPhoneMacs(user.physicalPhones)
    } else {
      username.value = ''
      name.value = ''
      surname.value = ''
      email.value = ''
      accountEnabled.value = true
      extension.value = ''
      mobile.value = ''
      voicemail.value = false
      const baseProfile = findBaseProfile(directory.profiles)
      profileId.value = baseProfile ? String(baseProfile.id) : ''
      groups.value = []
      devices.value = deviceOptions.value.filter((option) => option.id === 'webrtc')
      phoneMacs.value = []
    }
    validationIssues.value = {}
    initialIdentitySnapshot.value = identitySnapshot()
    initialSnapshot.value = formSnapshot()
    setTimeout(
      () =>
        focusUnlessFocusedWithin(
          formRef.value,
          isEdit.value
            ? !identityLocked.value
              ? nameRef.value
              : extensionRef.value
            : usernameRef.value,
        ),
      300,
    )
  },
)

watch(
  () => accountsLoading,
  (loading, wasLoading) => {
    if (isShown && user && wasLoading && !loading && !saving.value) {
      loadIdentity(user)
    }
  },
)

const clearIssue = (...fields: Field[]) => {
  if (fields.some((field) => validationIssues.value[field])) {
    validationIssues.value = Object.fromEntries(
      Object.entries(validationIssues.value).filter(([key]) => !fields.some((f) => f === key)),
    )
  }
}

watch(username, () => clearIssue('username'))
watch(name, () => clearIssue('name'))
watch(surname, () => clearIssue('surname'))
watch(email, () => clearIssue('email'))
watch(password, () => clearIssue('password'))
watch(confirmPassword, () => clearIssue('confirmPassword'))
watch(extension, () => clearIssue('extension'))
watch(mobile, () => clearIssue('mobile'))
watch(profileId, () => clearIssue('profileId'))

const {
  mutate,
  isLoading: saving,
  error: saveError,
  reset,
} = useMutation({
  mutation: async () => {
    if (user) {
      if (accountEditable.value) {
        await saveAccount(user.username, accountChanges())
      }
      const current = getUserSettings(user)
      const next = nextSettings()
      await applyUserSettingsSteps(user, planUserSettingsUpdate(current, next))

      if (showPhones.value && next.extension !== '') {
        await phonesField.value?.save(
          getAssignedPhoneMacs(user.physicalPhones),
          next.extension,
          next.extension !== current.extension,
        )
      }
      return user.username
    }
    const newUser = v.parse(NewUserSchema, {
      username: username.value,
      name: name.value,
      surname: surname.value,
      password: password.value,
      confirmPassword: confirmPassword.value,
      extension: extension.value,
      mobile: mobile.value,
    })
    const settings = nextSettings()
    const created = await createUser(
      newUser,
      isSetup.value
        ? { ...settings, extension: newUser.extension, voicemail: false, devices: ['webrtc'] }
        : settings,
    )

    if (accountEditable.value) {
      const changes: AccountChanges = {}

      if (email.value.trim() !== '') {
        changes.mail = email.value.trim()
      }
      if (!accountEnabled.value) {
        changes.locked = true
      }
      try {
        await saveAccount(newUser.username, changes)
      } catch (error) {
        createdAccountError.value = error
      }
    }

    if (showPhones.value && created.mainExtension !== '') {
      try {
        await phonesField.value?.save([], created.mainExtension, false)
      } catch (error) {
        createdPhonesError.value = error
      }
    }
    return newUser.username
  },
  onSuccess() {
    const displayName = user
      ? ((accountEditable.value ? accountChanges().display_name : undefined) ?? user.displayName)
      : getFullName({ name: name.value, surname: surname.value })
    const accountError = createdAccountError.value
    createdAccountError.value = null
    const phonesError = createdPhonesError.value
    createdPhonesError.value = null
    const notSynchronized = accountSynchronized.value === false
    setTimeout(() => {
      notificationsStore.createNotification({
        kind: 'success',
        title: user ? t('users.user_updated') : t('users.user_created'),
        description: user
          ? t('users.user_updated_description', { name: displayName })
          : t('users.user_created_description', { name: displayName }),
      })

      if (accountError) {
        notificationsStore.createNotification({
          kind: 'error',
          title: t('users.cannot_save_account'),
          description: getErrorDescription(new AccountSaveError(accountError)),
        })
      }

      if (phonesError) {
        notificationsStore.createNotification({
          kind: 'error',
          title: getErrorTitle(phonesError),
          description: `${getErrorDescription(phonesError)} ${t('users.assign_missing_phones')}`,
        })
      }

      if (notSynchronized) {
        notificationsStore.createNotification({
          kind: 'warning',
          title: t('users.cannot_sync_users'),
          description: t('users.users_list_not_updated', { action: t('users.sync_users') }),
        })
      }
    }, 500)
    emit('close')
  },
  onError(error) {
    const cause = error instanceof UserSettingsStepError ? error.cause : error

    if (error instanceof AccountSaveError && isAccountMissing(error.original) && user) {
      const name = user.username
      setTimeout(() => {
        notificationsStore.createNotification({
          kind: 'error',
          title: t('users.cannot_save_account'),
          description: t('users.user_no_longer_exists_description', {
            name,
            action: t('users.sync_users'),
          }),
        })
      }, 500)
      emit('close')
      return
    }

    if (isUserExistsFailure(error)) {
      validationIssues.value = { username: 'users.username_already_exists' }
      focusAfterSave.value = 'username'
    } else if (
      error instanceof UserSettingsStepError &&
      error.step.kind === 'extension' &&
      getExtensionErrorKind(cause) === 'in_use'
    ) {
      validationIssues.value = { extension: 'users.extension_in_use' }
      focusAfterSave.value = 'extension'
    } else if (
      error instanceof AccountSaveError &&
      getAccountErrorCode(error.original) === 'invalid_mail'
    ) {
      validationIssues.value = { email: 'users.email_invalid' }
      focusAfterSave.value = 'email'
    } else if (
      error instanceof AccountSaveError &&
      getAccountErrorCode(error.original) === 'invalid_display_name'
    ) {
      const field = nameFieldWithControlCharacters() ?? 'name'
      validationIssues.value = { [field]: NAME_CONTROL_CHARACTERS }
      focusAfterSave.value = field
    } else {
      focusAfterSave.value = 'error'
    }

    if (!isShown) {
      notificationsStore.createNotification({
        kind: 'error',
        title: getErrorTitle(error),
        description: getErrorDescription(error),
      })
    }
  },
  onSettled() {
    Promise.all([
      invalidateUsers(),
      invalidateAccounts(),
      queryCache.invalidateQueries({ key: [PHONES_KEY] }),
    ]).catch(() => undefined)
  },
})

watch(saving, async (isSaving) => {
  if (isSaving || focusAfterSave.value === null) {
    return
  }
  const target = focusAfterSave.value
  focusAfterSave.value = null
  await nextTick()

  if (target === 'error') {
    focusElement(errorRef)
  } else {
    focusElement(fieldRefs[target])
  }
})

const describeStep = (step: UserSettingsStep): string => {
  switch (step.kind) {
    case 'enable_device':
      return t('users.step_done_enable_device', { device: t(`users.device_${step.device}`) })
    case 'disable_device':
      return t('users.step_done_disable_device', { device: t(`users.device_${step.device}`) })
    default:
      return t(`users.step_done_${step.kind}`)
  }
}

const getErrorTitle = (error: unknown): string => {
  if (error instanceof AccountSaveError) {
    return t('users.cannot_save_account')
  }
  if (error instanceof UserSettingsStepError) {
    return t(`users.step_failed_${error.step.kind}`)
  }
  if (error instanceof PhoneChangeError) {
    return t(`users.cannot_${error.kind}_phone`, { phone: getPhoneLabel(error.phone) })
  }
  return isEdit.value ? t('users.cannot_save_user') : t('users.cannot_create_user')
}

const errorTitle = computed(() => getErrorTitle(saveError.value))

const describeStepError = (error: UserSettingsStepError): string => {
  if (error.step.kind === 'extension') {
    const kind = getExtensionErrorKind(error.cause)

    if (kind !== 'unknown') {
      return t(`users.extension_error_${kind}`, { limit: limitsState.value.data?.limit ?? '' })
    }
  }
  return describeError(error.cause)
}

const getErrorDescription = (error: unknown): string => {
  if (error instanceof AccountSaveError) {
    const code = getAccountErrorCode(error.original)
    return code
      ? t(`users.account_error_${code}`, { brand: runtimeConfigStore.config.brandName })
      : describeError(error.original)
  }
  if (error instanceof UserSettingsStepError) {
    const detail = describeStepError(error)
    const applied =
      error.completed.length > 0
        ? `${detail} ${t('users.steps_already_applied', {
            steps: error.completed.map(describeStep).join(', '),
          })}`
        : detail

    return accountSaved.value ? `${applied} ${t('users.account_already_saved')}` : applied
  }
  if (error instanceof PhoneChangeError) {
    const detail = describeError(error.cause)

    return error.completed.length > 0
      ? `${detail} ${t('users.phones_already_updated', {
          phones: error.completed.map(getPhoneLabel).join(', '),
        })}`
      : detail
  }

  if (isValueTooLongFailure(error)) {
    return t('users.create_error_value_too_long')
  }
  if (isCsvImportError(error)) {
    return error.code === 'import_failed' && error.problems.length > 0
      ? describeImportProblems(error.problems, t, () => undefined)
      : t(`users.import_error_${error.code}`)
  }

  if (error instanceof CreatedUserNotFoundError) {
    return t('users.created_user_not_found')
  }
  return isApiError(error) || error instanceof Error ? describeError(error) : ''
}

const errorDescription = computed(() => getErrorDescription(saveError.value))

function collectIssues(issues: v.BaseIssue<unknown>[], target: Partial<Record<Field, string>>) {
  for (const issue of issues) {
    const key = issue.path?.[0]?.key

    if (typeof key === 'string' && !(key in target)) {
      target[key as Field] = issue.message
    }
  }
}

function validate(): boolean {
  const issues: Partial<Record<Field, string>> = {}
  const settings = v.safeParse(UserSettingsSchema, {
    ...nextSettings(),
    extension: isSetup.value ? extension.value : effectiveExtension.value,
    profileId:
      isSetup.value && !isEdit.value
        ? (findBaseProfile(directory.profiles)?.id ?? null)
        : nextSettings().profileId,
  })

  if (!isEdit.value) {
    const newUser = v.safeParse(NewUserSchema, {
      username: username.value,
      name: name.value,
      surname: surname.value,
      password: password.value,
      confirmPassword: confirmPassword.value,
      extension: extension.value,
      mobile: mobile.value,
    })

    if (!newUser.success) {
      collectIssues(newUser.issues, issues)
      showPasswordErrors.value = true
    }
    const conflicts = getNewUserConflicts(
      { username: username.value.trim().toLowerCase(), extension: extension.value.trim() },
      users,
      isSetup.value ? reservedExtensions : [],
    )

    for (const [field, message] of Object.entries(conflicts)) {
      if (!(field in issues)) {
        issues[field as Field] = message
      }
    }

    if (
      !isSetup.value &&
      accountEditable.value &&
      needsExtensionForAccount({
        superadmin: isSuperadmin.value,
        extension: extension.value,
        mail: email.value,
        enabled: accountEnabled.value,
      })
    ) {
      issues.extension ??= 'users.extension_required_for_account'
    }
  } else if (!isSetup.value) {
    const changedDisplayName = accountEditable.value ? accountChanges().display_name : undefined

    if (changedDisplayName !== undefined && name.value.trim() === '') {
      issues.name = 'users.name_required'
    } else if (
      changedDisplayName !== undefined &&
      changedDisplayName.length > DISPLAY_NAME_MAX_LENGTH
    ) {
      issues.name = 'users.full_name_too_long'
    }
    const owner = findUserByExtension(users, extension.value.trim())

    if (isRemovingExtension(savedExtension.value, extension.value)) {
      issues.extension = EXTENSION_ISSUE_MESSAGES.required
    } else if (owner && owner.username !== user?.username) {
      issues.extension = 'users.extension_already_assigned'
    }
  }

  if (!isEdit.value || (accountEditable.value && accountChanges().display_name !== undefined)) {
    for (const [field, value] of [
      ['name', name.value],
      ['surname', surname.value],
    ] as const) {
      if (hasControlCharacters(value.trim())) {
        issues[field] ??= NAME_CONTROL_CHARACTERS
      }
    }
  }

  if (!settings.success) {
    collectIssues(settings.issues, issues)
  }

  if (
    isEdit.value &&
    ![savedExtension.value, ''].includes(extension.value.trim()) &&
    !isValidExtension(extension.value.trim())
  ) {
    issues.extension ??= 'users.extension_invalid'
  }

  if (accountEditable.value) {
    const mail = v.safeParse(EmailSchema, email.value)

    if (!mail.success) {
      issues.email = mail.issues[0].message
    }
  }

  if (isSetup.value && !isEdit.value && issues.profileId) {
    issues.extension ??= 'users.base_profile_missing'
    delete issues.profileId
  }

  const ordered: Field[] = [
    'username',
    'name',
    'surname',
    'password',
    'confirmPassword',
    'email',
    'extension',
    'mobile',
    'profileId',
  ]
  validationIssues.value = Object.fromEntries(
    ordered.filter((field) => issues[field]).map((field) => [field, issues[field]]),
  )
  const firstInvalid = ordered.find((field) => validationIssues.value[field])

  if (firstInvalid) {
    focusElement(fieldRefs[firstInvalid])
    return false
  }
  return true
}

function save() {
  if (readOnly.value || isCreationBlocked.value) {
    return
  }
  reset()

  if (validate()) {
    mutate()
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

const issue = (field: Field) => {
  const key = validationIssues.value[field]
  return key ? t(key, ISSUE_PARAMS[key] ?? {}) : ''
}

const extensionChangeWarning = computed(
  () =>
    isEdit.value && !isSetup.value && isChangingExtension(savedExtension.value, extension.value),
)
</script>

<template>
  <NeSideDrawer
    :is-shown="isShown"
    :title="title"
    :close-aria-label="t('shell.close_side_drawer')"
    @close="requestClose"
  >
    <form ref="formRef" class="flex flex-col gap-6" novalidate @submit.prevent="save">
      <fieldset class="flex min-w-0 flex-col gap-6">
        <NeInlineNotification
          v-if="isCreationBlocked"
          kind="info"
          :title="creationBlocked"
          :description="t('users.users_created_externally', { action: t('users.sync_users') })"
          data-testid="user-creation-blocked"
        />
        <NeSkeleton
          v-if="accountsPending"
          :lines="isEdit ? 2 : 4"
          data-testid="user-account-skeleton"
        />
        <ReadOnlyField
          v-else-if="accountEditable && readOnly"
          :value="accountEnabled ? t('common.enabled') : t('common.disabled')"
          :label="t('common.status')"
        />
        <div v-else-if="accountEditable" class="flex flex-col">
          <NeFormItemLabel>{{ t('common.status') }}</NeFormItemLabel>
          <NeToggle
            v-model="accountEnabled"
            :label="accountEnabled ? t('common.enabled') : t('common.disabled')"
            :disabled="saving || statusLocked || isCreationBlocked"
            data-testid="user-status-toggle"
          />
          <p class="text-secondary-neutral mt-2 text-sm" data-testid="user-status-helper">
            {{
              statusLocked
                ? t(`users.${accountRestriction}_restricted`, {
                    brand: runtimeConfigStore.config.brandName,
                  })
                : t('users.account_status_helper', { brand: runtimeConfigStore.config.brandName })
            }}
          </p>
        </div>
        <template v-if="isEdit && showAccount">
          <NeTextInput
            ref="nameRef"
            v-model="name"
            :label="t('users.name')"
            :invalid-message="issue('name')"
            :disabled="!readOnly && (saving || identityLocked || accountsPending)"
            :readonly="readOnly"
          />
          <NeTextInput
            ref="surnameRef"
            v-model="surname"
            :label="t('users.surname')"
            :invalid-message="issue('surname')"
            :disabled="!readOnly && (saving || identityLocked || accountsPending)"
            :readonly="readOnly"
            :optional="!readOnly"
            :optional-label="t('common.optional')"
          />
          <NeTextInput
            ref="emailRef"
            v-model="email"
            type="email"
            :label="t('users.email')"
            :placeholder="editablePlaceholder(readOnly, t('users.email_placeholder'))"
            :invalid-message="issue('email')"
            :optional="!readOnly"
            :optional-label="t('common.optional')"
            :disabled="!readOnly && (saving || identityLocked || accountsPending)"
            :readonly="readOnly"
            autocomplete="off"
          />
        </template>
        <template v-if="!isEdit">
          <NeTextInput
            ref="usernameRef"
            v-model.trim="username"
            :label="t('users.username')"
            :invalid-message="issue('username')"
            :disabled="saving || isCreationBlocked"
            autocomplete="off"
          />
          <NeTextInput
            ref="nameRef"
            v-model="name"
            :label="t('users.name')"
            :invalid-message="issue('name')"
            :disabled="saving"
          />
          <NeTextInput
            ref="surnameRef"
            v-model="surname"
            :label="t('users.surname')"
            :invalid-message="issue('surname')"
            :disabled="saving"
          />
          <div class="flex flex-col gap-2">
            <NeTextInput
              ref="passwordRef"
              v-model="password"
              is-password
              :label="t('users.password')"
              :invalid-message="issue('password')"
              :disabled="saving"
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
            v-model="confirmPassword"
            is-password
            :label="t('users.confirm_password')"
            :invalid-message="issue('confirmPassword')"
            :disabled="saving"
            :show-password-label="t('ne_text_input.show_password')"
            :hide-password-label="t('ne_text_input.hide_password')"
            autocomplete="new-password"
          />
          <NeSkeleton v-if="accountsPending" :lines="2" />
          <NeTextInput
            v-else-if="accountEditable"
            ref="emailRef"
            v-model="email"
            type="email"
            :label="t('users.email')"
            :placeholder="t('users.email_placeholder')"
            :invalid-message="issue('email')"
            optional
            :optional-label="t('common.optional')"
            :disabled="saving || isCreationBlocked"
            autocomplete="off"
          />
        </template>
        <div v-if="!(isEdit && isSetup)" class="flex flex-col gap-2">
          <NeTextInput
            ref="extensionRef"
            v-model.trim="extension"
            :label="t('users.extension')"
            :placeholder="editablePlaceholder(readOnly, t('users.extension_placeholder'))"
            :helper-text="t('users.extension_helper')"
            :invalid-message="issue('extension')"
            :optional="(isSetup || !isEdit) && !readOnly"
            :optional-label="t('common.optional')"
            :disabled="saving"
            :readonly="readOnly"
            inputmode="numeric"
          />
          <NeInlineNotification
            v-if="extensionChangeWarning"
            kind="warning"
            :title="t('users.extension_change_warning_title')"
            :description="t('users.extension_change_warning_description')"
          />
        </div>
        <NeTextInput
          ref="mobileRef"
          v-model="mobile"
          :label="t('users.mobile_number')"
          :invalid-message="issue('mobile')"
          :helper-text="
            mobileAvailable
              ? t('users.mobile_number_helper', { brand: runtimeConfigStore.config.brandName })
              : t('users.cannot_load_mobile')
          "
          :optional="!readOnly"
          :optional-label="t('common.optional')"
          :disabled="saving || (!readOnly && !mobileAvailable)"
          :readonly="readOnly"
          inputmode="tel"
        />
        <template v-if="!isSetup || isEdit">
          <div class="flex flex-col">
            <ReadOnlyField
              v-if="readOnly"
              :value="voicemail ? t('common.enabled') : t('common.disabled')"
              :label="t('users.voicemail')"
            />
            <template v-else>
              <NeFormItemLabel>{{ t('users.voicemail') }}</NeFormItemLabel>
              <NeToggle
                v-model="voicemail"
                :label="voicemail ? t('common.enabled') : t('common.disabled')"
                :disabled="
                  saving || needsSavedExtension || effectiveExtension === '' || !voicemailAvailable
                "
              />
            </template>
            <p v-if="!voicemailAvailable" class="text-secondary-neutral mt-2 text-sm">
              {{ t('users.cannot_load_voicemail') }}
            </p>
          </div>
          <ReadOnlyField
            v-if="readOnly"
            :value="profileLabel"
            :label="t('users.profile')"
            :helper-text="t('users.profile_helper')"
          />
          <NeCombobox
            v-else
            ref="profileRef"
            v-model="profileId"
            :label="t('users.profile')"
            :options="profileOptions"
            :placeholder="t('users.choose_profile')"
            :helper-text="
              profilesAvailable ? t('users.profile_helper') : t('users.cannot_load_profiles')
            "
            :invalid-message="issue('profileId')"
            :disabled="saving || !profilesAvailable"
            :no-results-label="t('ne_combobox.no_results')"
            :limited-options-label="t('ne_combobox.limited_options_label')"
            :no-options-label="t('ne_combobox.no_options_label')"
            :selected-label="t('ne_combobox.selected')"
            :user-input-label="t('ne_combobox.user_input_label')"
            :optional-label="t('common.optional')"
          />
          <MultiselectWithSelectAll
            v-model="groups"
            :label="t('users.groups')"
            :options="groupOptions"
            :placeholder="t('users.choose_groups')"
            :helper-text="
              groupsAvailable ? t('users.groups_helper') : t('users.cannot_load_groups')
            "
            optional
            :disabled="saving || !groupsAvailable"
            :read-only="readOnly"
            :no-results-label="t('ne_combobox.no_results')"
            :limited-options-label="t('ne_combobox.limited_options_label')"
            :no-options-label="t('users.no_groups_available')"
            :user-input-label="t('ne_combobox.user_input_label')"
            :optional-label="t('common.optional')"
            :remove-label="t('common.remove')"
          />
          <MultiselectWithSelectAll
            v-model="devices"
            :label="t('users.devices')"
            :options="deviceOptions"
            :placeholder="t('users.choose_devices')"
            :helper-text="
              needsSavedExtension || effectiveExtension === ''
                ? t('users.devices_need_extension')
                : t('users.devices_helper')
            "
            optional
            :disabled="saving || needsSavedExtension || effectiveExtension === ''"
            :read-only="readOnly"
            :no-results-label="t('ne_combobox.no_results')"
            :limited-options-label="t('ne_combobox.limited_options_label')"
            :no-options-label="t('ne_combobox.no_options_label')"
            :user-input-label="t('ne_combobox.user_input_label')"
            :optional-label="t('common.optional')"
            :remove-label="t('common.remove')"
          />
          <UserPhonesField
            v-if="isShown && showPhones"
            ref="phonesField"
            v-model="phoneMacs"
            :username="user?.username ?? ''"
            :max-phones="getMaxPhones(otherDevicesCount)"
            :phones-without-mac="phonesWithoutMac"
            :disabled="saving || effectiveExtension === ''"
            :disabled-reason="effectiveExtension === '' ? t('users.phones_need_extension') : ''"
            :read-only="readOnly"
          />
        </template>
      </fieldset>
      <div v-if="saveError" ref="errorRef" tabindex="-1" data-testid="user-save-error">
        <NeInlineNotification kind="error" :title="errorTitle" :description="errorDescription" />
      </div>
      <div class="pt-2">
        <hr class="mb-8" />
        <div class="flex justify-end gap-3">
          <NeButton v-if="readOnly" kind="primary" size="lg" @click="requestClose">
            {{ t('common.close') }}
          </NeButton>
          <template v-else>
            <NeButton kind="tertiary" size="lg" :disabled="saving" @click="requestClose">
              {{ t('common.cancel') }}
            </NeButton>
            <NeButton
              kind="primary"
              size="lg"
              type="submit"
              :loading="saving"
              :disabled="saving || isCreationBlocked"
            >
              {{ isEdit ? t('common.save') : t('users.create') }}
            </NeButton>
          </template>
        </div>
      </div>
    </form>
    <DiscardChangesModal
      :visible="isShownDiscardModal"
      @close="isShownDiscardModal = false"
      @discard="discardChanges"
    />
  </NeSideDrawer>
</template>
