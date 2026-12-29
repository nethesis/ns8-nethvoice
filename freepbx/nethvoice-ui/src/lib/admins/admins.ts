//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { apiV2, unwrap } from '@/lib/api/v2'
import { getApiErrorType, getFieldErrors, isApiError } from '@/lib/api/errors'
import { SECTIONS, SUPERADMIN, type Section } from '@/lib/permissions/permissions'
import { EmailSchema } from '@/lib/users/accounts'
import { getFullName, NEW_ACCOUNT_ENTRIES } from '@/lib/users/createUser'
import { DISPLAY_NAME_MAX_LENGTH, hasControlCharacters } from '@/lib/users/csv'
import type { components } from '@/lib/api/schema-v2'

export const ADMINS_KEY = 'admins'

export const ADMIN_CANDIDATES_KEY = 'adminCandidates'

export const FULL_ACCESS = 'full_access'

export const ADMIN_ERROR_CODES = [
  'invalid_request',
  'own_account',
  'protected_account',
  'administrator_account',
  'already_granted',
  'user_not_found',
  'admin_not_found',
  'domain_not_manageable',
  'domain_unavailable',
  'provider_error',
  'store_unavailable',
  'two_factor_unavailable',
  'account_created',
] as const

export type AdminErrorCode = (typeof ADMIN_ERROR_CODES)[number]

export type AdminControlReason = 'external' | 'unavailable'

export type AdminAccess = 'full' | 'sections'

export type AdminGrant = Section | typeof FULL_ACCESS

export type AdminPermission = AdminGrant | typeof SUPERADMIN

export type AdminAccount = {
  username: string
  displayName: string
  administrator: boolean
  permissions: AdminPermission[]
  readOnly: boolean
  twoFactorRequired: boolean
  twoFactorEnabled: boolean | null
  locked: boolean | null
  exists: boolean | null
  hasExtension: boolean | null
  editable: boolean
  removable: boolean
}

export type AdminControl = {
  admins: AdminAccount[]
  manageable: boolean
  reason: AdminControlReason | null
  storeAvailable: boolean
}

export type AdminCandidate = { username: string; displayName: string; locked: boolean | null }

export type AdminSettings = {
  permissions: AdminGrant[]
  readOnly: boolean
  twoFactorRequired: boolean
}

const PERMISSIONS: readonly string[] = [SUPERADMIN, FULL_ACCESS, ...SECTIONS]

const isPermission = (value: string): value is AdminPermission => PERMISSIONS.includes(value)

const isSection = (value: string): value is Section =>
  (SECTIONS as readonly string[]).includes(value)

const AdminAccountSchema = v.object({
  username: v.pipe(v.string(), v.nonEmpty()),
  display_name: v.optional(v.nullable(v.string()), null),
  source: v.picklist(['administrator', 'granted']),
  permissions: v.array(v.string()),
  read_only: v.optional(v.boolean(), false),
  two_factor_required: v.optional(v.boolean(), false),
  two_factor_enabled: v.optional(v.nullable(v.boolean()), null),
  locked: v.optional(v.nullable(v.boolean()), null),
  exists: v.optional(v.nullable(v.boolean()), null),
  has_extension: v.optional(v.nullable(v.boolean()), null),
  editable: v.optional(v.boolean(), false),
  removable: v.optional(v.boolean(), false),
})

const AdminControlSchema = v.object({
  admins: v.array(AdminAccountSchema),
  manageable: v.boolean(),
  reason: v.optional(v.nullable(v.picklist(['external', 'unavailable'])), null),
  store_available: v.optional(v.boolean(), true),
})

const CandidatesSchema = v.object({
  candidates: v.array(
    v.object({
      username: v.pipe(v.string(), v.nonEmpty()),
      display_name: v.optional(v.nullable(v.string()), null),
      locked: v.optional(v.nullable(v.boolean()), null),
    }),
  ),
})

export function sortPermissions(permissions: readonly AdminGrant[]): AdminGrant[]
export function sortPermissions(permissions: readonly AdminPermission[]): AdminPermission[]
export function sortPermissions(permissions: readonly AdminPermission[]): AdminPermission[] {
  if (permissions.includes(SUPERADMIN)) {
    return [SUPERADMIN]
  }
  if (permissions.includes(FULL_ACCESS)) {
    return [FULL_ACCESS]
  }
  return SECTIONS.filter((section) => permissions.includes(section))
}

export const parseAdminAccount = (raw: unknown): AdminAccount => {
  const admin = v.parse(AdminAccountSchema, raw)
  const administrator = admin.source === 'administrator'

  return {
    username: admin.username,
    displayName: admin.display_name ?? '',
    administrator,
    permissions: administrator
      ? [SUPERADMIN]
      : sortPermissions(admin.permissions.filter(isPermission)),
    readOnly: admin.read_only && !administrator,
    twoFactorRequired: admin.two_factor_required,
    twoFactorEnabled: admin.two_factor_enabled,
    locked: admin.locked,
    exists: admin.exists,
    hasExtension: admin.has_extension,
    editable: admin.editable && !administrator,
    removable: admin.removable && !administrator,
  }
}

export const parseAdminControl = (raw: unknown): AdminControl => {
  const control = v.parse(AdminControlSchema, raw)

  return {
    admins: control.admins.map(parseAdminAccount),
    manageable: control.manageable,
    reason: control.manageable ? null : (control.reason ?? 'unavailable'),
    storeAvailable: control.store_available,
  }
}

export const parseAdminCandidates = (raw: unknown): AdminCandidate[] =>
  v.parse(CandidatesSchema, raw).candidates.map((candidate) => ({
    username: candidate.username,
    displayName: candidate.display_name ?? '',
    locked: candidate.locked,
  }))

export const canResetTwoFactor = (admin: AdminAccount): boolean =>
  !admin.administrator && admin.twoFactorEnabled === true

export const getAdminControl = async (): Promise<AdminControl> =>
  parseAdminControl(unwrap(await apiV2.GET('/admins')).access_control)

export const searchAdminCandidates = async (
  search: string,
  signal?: AbortSignal,
): Promise<AdminCandidate[]> =>
  parseAdminCandidates(
    unwrap(
      await apiV2.GET('/admins/candidates', {
        params: { query: search ? { search } : {} },
        signal,
      }),
    ),
  )

type AccessBody = components['schemas']['V2AdminsAccess']

export type NewAdmin = components['schemas']['V2AdminsGrant']

const toAccessBody = (settings: AdminSettings): AccessBody => ({
  permissions: settings.permissions,
  read_only: settings.readOnly,
  two_factor_required: settings.twoFactorRequired,
})

// The saved account as the list shows it, or null when the answer does not describe it.
const readSavedAdmin = (data: { admin?: unknown } | undefined): AdminAccount | null => {
  try {
    return parseAdminAccount(data?.admin)
  } catch {
    return null
  }
}

export const grantAdmin = async (newAdmin: NewAdmin): Promise<AdminAccount | null> =>
  readSavedAdmin(unwrap(await apiV2.POST('/admins', { body: newAdmin })))

export const updateAdmin = async (
  username: string,
  settings: AdminSettings,
): Promise<AdminAccount | null> =>
  readSavedAdmin(
    unwrap(
      await apiV2.PUT('/admins/{username}', {
        params: { path: { username } },
        body: toAccessBody(settings),
      }),
    ),
  )

const byListOrder = (a: AdminAccount, b: AdminAccount) =>
  Number(b.administrator) - Number(a.administrator) ||
  a.username.toLowerCase().localeCompare(b.username.toLowerCase())

// The list with a saved account in place of its old row, in the order of the server.
export const withSavedAdmin = (control: AdminControl, admin: AdminAccount): AdminControl => ({
  ...control,
  admins: [
    ...control.admins.filter(
      (item) => item.username.toLowerCase() !== admin.username.toLowerCase(),
    ),
    admin,
  ].sort(byListOrder),
})

export const withoutAdmin = (control: AdminControl, username: string): AdminControl => ({
  ...control,
  admins: control.admins.filter((item) => item.username.toLowerCase() !== username.toLowerCase()),
})

export const removeAdmin = async (username: string): Promise<void> => {
  await apiV2.DELETE('/admins/{username}', { params: { path: { username } } })
}

export const resetAdminTwoFactor = async (username: string): Promise<void> => {
  await apiV2.DELETE('/admins/{username}/two-factor', { params: { path: { username } } })
}

export const getAdminErrorCode = (error: unknown): AdminErrorCode | null => {
  if (!isApiError(error) || error.status < 400) {
    return null
  }
  const type = getApiErrorType(error)
  const known = [type === 'bad_request' || type === 'validation_error' ? 'invalid_request' : type]
  const code = known.find((item) => ADMIN_ERROR_CODES.some((candidate) => candidate === item))
  return (code as AdminErrorCode | undefined) ?? null
}

export const isFullAccess = (permissions: readonly AdminPermission[]): boolean =>
  permissions.includes(FULL_ACCESS)

export const getAdminSections = (permissions: readonly AdminPermission[]): Section[] =>
  permissions.filter(isSection)

export const buildPermissions = (access: AdminAccess, sections: readonly string[]): AdminGrant[] =>
  access === 'full' ? [FULL_ACCESS] : SECTIONS.filter((section) => sections.includes(section))

export const getAdminAccess = (permissions: readonly AdminPermission[]): AdminAccess =>
  isFullAccess(permissions) ? 'full' : 'sections'

export const ACCESS_LEVELS = ['superadmin', 'administrator', 'limited', 'read_only'] as const

export type AccessLevel = (typeof ACCESS_LEVELS)[number]

export type GrantedAccessLevel = Exclude<AccessLevel, 'superadmin'>

export const ACCESS_LEVEL_LABELS: Record<AccessLevel, string> = {
  superadmin: 'admin_control.superadmin',
  administrator: 'admin_control.full_access',
  limited: 'admin_control.selected_sections',
  read_only: 'admin_control.read_only_badge',
}

export const getAccessLevel = (
  admin: Pick<AdminAccount, 'administrator' | 'permissions' | 'readOnly'>,
): AccessLevel => {
  if (admin.administrator) {
    return 'superadmin'
  }
  if (admin.readOnly) {
    return 'read_only'
  }
  return isFullAccess(admin.permissions) ? 'administrator' : 'limited'
}

export const getLevelSections = (permissions: readonly AdminPermission[]): Section[] =>
  isFullAccess(permissions) ? [...SECTIONS] : getAdminSections(permissions)

export const buildLevelSettings = (
  level: GrantedAccessLevel,
  sections: readonly string[],
  twoFactorRequired: boolean,
): AdminSettings => ({
  permissions: buildPermissions(level === 'administrator' ? 'full' : 'sections', sections),
  readOnly: level === 'read_only',
  twoFactorRequired,
})

export type TwoFactorStatus = 'configured' | 'not_configured' | 'disabled' | 'unknown'

export const getTwoFactorStatus = (
  admin: Pick<AdminAccount, 'twoFactorEnabled' | 'twoFactorRequired'>,
): TwoFactorStatus => {
  if (admin.twoFactorEnabled === null) {
    return 'unknown'
  }
  if (admin.twoFactorEnabled) {
    return 'configured'
  }
  return admin.twoFactorRequired ? 'not_configured' : 'disabled'
}

export const isSameSettings = (first: AdminSettings, second: AdminSettings): boolean =>
  first.readOnly === second.readOnly &&
  first.twoFactorRequired === second.twoFactorRequired &&
  sortPermissions(first.permissions).join() === sortPermissions(second.permissions).join()

export const SectionsSchema = v.pipe(
  v.object({ access: v.picklist(['full', 'sections']), sections: v.array(v.string()) }),
  v.forward(
    v.partialCheck(
      [['access'], ['sections']],
      (input) => input.access === 'full' || input.sections.some(isSection),
      'admin_control.sections_required',
    ),
    ['sections'],
  ),
)

const withoutControlCharacters = <TSchema extends v.GenericSchema<string, string>>(
  schema: TSchema,
) =>
  v.pipe(
    schema,
    v.check((value: string) => !hasControlCharacters(value), 'users.name_control_characters'),
  )

export const NewAdminAccountSchema = v.pipe(
  v.object({
    ...NEW_ACCOUNT_ENTRIES,
    name: withoutControlCharacters(NEW_ACCOUNT_ENTRIES.name),
    surname: withoutControlCharacters(NEW_ACCOUNT_ENTRIES.surname),
    email: EmailSchema,
  }),
  v.forward(
    v.partialCheck(
      [['password'], ['confirmPassword']],
      (input) => input.password === input.confirmPassword,
      'users.passwords_do_not_match',
    ),
    ['confirmPassword'],
  ),
  v.forward(
    v.partialCheck(
      [['name'], ['surname']],
      (input) => getFullName(input).length <= DISPLAY_NAME_MAX_LENGTH,
      'users.full_name_too_long',
    ),
    ['name'],
  ),
)

export type NewAdminAccount = v.InferOutput<typeof NewAdminAccountSchema>

export type NewAdminField = keyof NewAdminAccount

export const buildNewAdmin = (
  username: string,
  settings: AdminSettings,
  account?: NewAdminAccount,
): NewAdmin => ({
  username,
  ...toAccessBody(settings),
  ...(account
    ? {
        account: {
          display_name: getFullName(account),
          password: account.password,
          ...(account.email ? { mail: account.email } : {}),
        },
      }
    : {}),
})

const NEW_ADMIN_FIELD_ISSUES: Record<
  string,
  Record<string, { field: NewAdminField; message: string }>
> = {
  username: {
    already_exists: { field: 'username', message: 'users.username_already_exists' },
    invalid_format: { field: 'username', message: 'users.username_invalid' },
  },
  'account.mail': {
    invalid_mail: { field: 'email', message: 'users.email_invalid' },
    invalid_format: { field: 'email', message: 'users.email_invalid' },
  },
  'account.password': {
    password_rejected: { field: 'password', message: 'admin_control.password_rejected' },
  },
  'account.display_name': {
    too_long: { field: 'name', message: 'users.full_name_too_long' },
    invalid_format: { field: 'name', message: 'users.name_control_characters' },
  },
}

export const getNewAdminFieldIssue = (
  error: unknown,
): { field: NewAdminField; message: string } | null => {
  for (const [key, code] of Object.entries(getFieldErrors(error))) {
    const issue = NEW_ADMIN_FIELD_ISSUES[key]?.[code]

    if (issue) {
      return issue
    }
  }
  if (getAdminErrorCode(error) === 'protected_account') {
    return { field: 'username', message: 'admin_control.username_reserved' }
  }
  return null
}
