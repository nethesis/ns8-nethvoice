//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { apiV2, unwrap } from '@/lib/api/v2'
import { getApiErrorType, getFieldErrors, isApiError } from '@/lib/api/errors'
import { compareNatural } from '@/lib/common'
import { SECTIONS, SUPERADMIN, type Section } from '@/lib/permissions/permissions'
import { EmailSchema, type UserAccount } from '@/lib/users/accounts'
import { getFullName, NEW_ACCOUNT_ENTRIES } from '@/lib/users/createUser'
import { DISPLAY_NAME_MAX_LENGTH, hasControlCharacters } from '@/lib/users/csv'
import type { components } from '@/lib/api/schema-v2'

export const ADMINS_KEY = 'admins'

export const FULL_ACCESS = 'full_access'

export const READ_ONLY = 'read_only'

export const ADMIN_SOURCES = ['domain', 'domain_admin'] as const

export const ADMIN_REASONS = [
  'builtin',
  'own_account',
  'domain_admin',
  'domain_not_manageable',
] as const

export const ADMIN_ERROR_CODES = [
  'invalid_request',
  'own_account',
  'protected_account',
  'domain_admin',
  'local_account',
  'user_not_found',
  'domain_not_manageable',
  'domain_unavailable',
  'provider_error',
  'username_taken',
  'invalid_mail',
  'password_rejected',
  'account_created',
] as const

export type AdminSource = (typeof ADMIN_SOURCES)[number]

export type AdminReason = (typeof ADMIN_REASONS)[number]

export type AdminErrorCode = (typeof ADMIN_ERROR_CODES)[number]

export type AdminControlReason = 'external' | 'unavailable'

export type AdminAccess = 'full' | 'sections' | 'read_only'

export type AdminGrant = Section | typeof FULL_ACCESS

export type AdminPermission = AdminGrant | typeof SUPERADMIN

export type AdminAccount = {
  username: string
  displayName: string
  source: AdminSource
  permissions: AdminPermission[]
  readOnly: boolean
  groups: string[]
  locked: boolean | null
  editable: boolean
  removable: boolean
  reason: AdminReason | null
  twoFactor: boolean | null
}

export type DomainGroup = {
  permission: AdminPermission | typeof READ_ONLY
  group: string
  exists: boolean | null
  members: string[] | null
}

export type LocalAdmin = {
  username: string
  permissions: AdminGrant[]
  readOnly: boolean
}

export type AdminControl = {
  prefix: string
  groups: Record<AdminGrant, string> & { read_only: string }
  manageable: boolean
  reason: AdminControlReason | null
  admins: AdminAccount[]
  domainGroups: DomainGroup[]
  localAdmins: LocalAdmin[]
}

export type AdminCandidate = {
  username: string
  displayName: string
  unavailable: AdminCandidateRestriction | null
}

export type AdminCandidateRestriction = 'already_admin' | 'reserved' | 'superadmin'

const PERMISSIONS: readonly string[] = [SUPERADMIN, FULL_ACCESS, ...SECTIONS]

const isPermission = (value: string): value is AdminPermission => PERMISSIONS.includes(value)

const isGroupPermission = (value: string): value is DomainGroup['permission'] =>
  value === READ_ONLY || isPermission(value)

const isGrant = (value: string): value is AdminGrant =>
  value !== SUPERADMIN && PERMISSIONS.includes(value)

const isSection = (value: string): value is Section =>
  (SECTIONS as readonly string[]).includes(value)

const GroupsSchema = v.object({
  full_access: v.string(),
  dashboard: v.string(),
  users: v.string(),
  trunks: v.string(),
  routes: v.string(),
  phones: v.string(),
  agents: v.string(),
  integrations: v.string(),
  read_only: v.optional(v.string(), ''),
})

const AdminAccountSchema = v.object({
  username: v.pipe(v.string(), v.nonEmpty()),
  display_name: v.optional(v.nullable(v.string()), null),
  source: v.picklist(ADMIN_SOURCES),
  permissions: v.array(v.string()),
  read_only: v.optional(v.boolean(), false),
  groups: v.optional(v.array(v.string()), []),
  locked: v.optional(v.nullable(v.boolean()), null),
  editable: v.boolean(),
  removable: v.boolean(),
  reason: v.optional(v.nullable(v.picklist(ADMIN_REASONS)), null),
  two_factor: v.optional(v.nullable(v.boolean()), null),
})

const DomainGroupSchema = v.object({
  permission: v.string(),
  group: v.string(),
  exists: v.nullable(v.boolean()),
  members: v.nullable(v.array(v.string())),
})

const LocalAdminSchema = v.object({
  username: v.pipe(v.string(), v.nonEmpty()),
  permissions: v.array(v.string()),
  read_only: v.optional(v.boolean(), false),
})

const AdminControlSchema = v.object({
  prefix: v.string(),
  groups: GroupsSchema,
  manageable: v.boolean(),
  reason: v.optional(v.nullable(v.picklist(['external', 'unavailable'])), null),
  admins: v.array(AdminAccountSchema),
  domain_groups: v.optional(v.array(DomainGroupSchema), []),
  local_admins: v.optional(v.array(LocalAdminSchema), []),
})

const RESERVED_USERNAME = /^(admin|support-.*)$/i

export const isReservedUsername = (username: string): boolean => RESERVED_USERNAME.test(username)

const PROTECTED_USERNAMES = ['administrator', 'guest', 'krbtgt', 'ldapservice']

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

const parseAdminAccount = (raw: v.InferOutput<typeof AdminAccountSchema>): AdminAccount => ({
  username: raw.username,
  displayName: raw.display_name ?? '',
  source: raw.source,
  permissions: sortPermissions(raw.permissions.filter(isPermission)),
  readOnly: raw.read_only && !raw.permissions.includes(SUPERADMIN),
  groups: raw.groups,
  locked: raw.locked,
  editable: raw.editable,
  removable: raw.removable,
  reason: raw.reason,
  twoFactor: raw.two_factor,
})

export const parseAdminControl = (raw: unknown): AdminControl => {
  const control = v.parse(AdminControlSchema, raw)

  return {
    prefix: control.prefix,
    groups: control.groups,
    manageable: control.manageable,
    reason: control.manageable ? null : (control.reason ?? 'unavailable'),
    admins: control.admins
      .map(parseAdminAccount)
      .sort((first, second) => compareNatural(first.username, second.username)),
    domainGroups: control.domain_groups.flatMap((group) =>
      isGroupPermission(group.permission) ? [{ ...group, permission: group.permission }] : [],
    ),
    localAdmins: control.local_admins
      .map((admin) => ({
        username: admin.username,
        permissions: sortPermissions(admin.permissions.filter(isGrant)),
        readOnly: admin.read_only,
      }))
      .sort((first, second) => compareNatural(first.username, second.username)),
  }
}

export const canResetTwoFactor = (admin: AdminAccount): boolean =>
  admin.twoFactor === true && admin.reason !== 'own_account'

export const resetAdminTwoFactor = async (username: string): Promise<void> => {
  await apiV2.DELETE('/admins/{username}/two-factor', { params: { path: { username } } })
}

export const getAdminControl = async (): Promise<AdminControl> =>
  parseAdminControl(unwrap(await apiV2.GET('/admins')).access_control)

export const setAdminPermissions = async (
  username: string,
  permissions: AdminGrant[],
  readOnly = false,
): Promise<void> => {
  await apiV2.PUT('/admins/{username}', {
    params: { path: { username } },
    body: { permissions, ...(readOnly ? { read_only: true } : {}) },
  })
}

export type AdminConversion =
  components['schemas']['V2AdminsAdminCreate'] | components['schemas']['V2AdminsGrant']

export const convertLocalAdmin = async (
  localUsername: string,
  conversion: AdminConversion,
): Promise<void> => {
  await apiV2.POST('/admins/{username}/convert', {
    params: { path: { username: localUsername } },
    body: conversion,
  })
}

export type NewAdmin = components['schemas']['V2AdminsAdminCreate']

export const createAdmin = async (newAdmin: NewAdmin): Promise<void> => {
  await apiV2.POST('/admins', { body: newAdmin })
}

export const removeAdmin = async (username: string): Promise<void> => {
  await apiV2.DELETE('/admins/{username}', { params: { path: { username } } })
}

export const getAdminErrorCode = (error: unknown): AdminErrorCode | null => {
  if (!isApiError(error) || error.status < 400) {
    return null
  }
  const type = getApiErrorType(error)
  const codes = [
    ...Object.values(getFieldErrors(error)),
    type === 'bad_request' || type === 'validation_error' ? 'invalid_request' : type,
  ]
  const known = codes.find((code) => ADMIN_ERROR_CODES.some((item) => item === code))
  return (known as AdminErrorCode | undefined) ?? null
}

export const isSuperadminAccess = (permissions: readonly AdminPermission[]): boolean =>
  permissions.includes(SUPERADMIN)

export const isFullAccess = (permissions: readonly AdminPermission[]): boolean =>
  permissions.includes(FULL_ACCESS)

export const getAdminSections = (permissions: readonly AdminPermission[]): Section[] =>
  permissions.filter(isSection)

export const buildPermissions = (
  access: AdminAccess,
  sections: readonly string[],
): AdminGrant[] => {
  const granted = SECTIONS.filter((section) => sections.includes(section))
  return access === 'full' || (access === 'read_only' && granted.length === SECTIONS.length)
    ? [FULL_ACCESS]
    : granted
}

export const getAdminAccess = (admin: {
  permissions: readonly AdminPermission[]
  readOnly: boolean
}): AdminAccess => {
  if (admin.readOnly) {
    return 'read_only'
  }
  return isFullAccess(admin.permissions) ? 'full' : 'sections'
}

export const getReadOnlySections = (permissions: readonly AdminPermission[]): Section[] =>
  isFullAccess(permissions) ? [...SECTIONS] : getAdminSections(permissions)

export const isSameAccess = (
  first: { permissions: readonly AdminPermission[]; readOnly: boolean },
  second: { permissions: readonly AdminPermission[]; readOnly: boolean },
): boolean => {
  const access = getAdminAccess(first)

  if (access !== getAdminAccess(second)) {
    return false
  }
  if (access === 'full') {
    return true
  }
  const sections = (admin: { permissions: readonly AdminPermission[] }) =>
    access === 'read_only'
      ? getReadOnlySections(admin.permissions)
      : getAdminSections(admin.permissions)
  const firstSections = sections(first)
  const secondSections = sections(second)
  return (
    firstSections.length === secondSections.length &&
    firstSections.every((section) => secondSections.includes(section))
  )
}

export const AdminFormSchema = v.pipe(
  v.object({
    username: v.pipe(v.string(), v.trim(), v.nonEmpty('admin_control.user_required')),
    access: v.picklist(['full', 'sections', 'read_only']),
    sections: v.array(v.string()),
  }),
  v.forward(
    v.partialCheck(
      [['access'], ['sections']],
      (input) => input.access === 'full' || input.sections.some(isSection),
      'admin_control.sections_required',
    ),
    ['sections'],
  ),
)

export type AdminForm = v.InferInput<typeof AdminFormSchema>

const sameUsername = (first: string, second: string) => first.toLowerCase() === second.toLowerCase()

export const getAdminCandidates = (
  accounts: readonly UserAccount[],
  admins: readonly AdminAccount[],
  signedInUsername: string,
): AdminCandidate[] =>
  accounts
    .filter((account) => !sameUsername(account.username, signedInUsername))
    .map((account) => {
      let unavailable: AdminCandidateRestriction | null = null

      if (admins.some((admin) => sameUsername(admin.username, account.username))) {
        unavailable = 'already_admin'
      } else if (isReservedUsername(account.username)) {
        unavailable = 'reserved'
      } else if (account.domainAdmin === true || account.adminAccess === 'superadmin') {
        unavailable = 'superadmin'
      }
      return { username: account.username, displayName: account.displayName, unavailable }
    })
    .sort((first, second) => compareNatural(first.username, second.username))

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
  account: NewAdminAccount,
  permissions: AdminGrant[],
  readOnly = false,
): NewAdmin => ({
  username: account.username,
  display_name: getFullName(account),
  password: account.password,
  ...(account.email ? { mail: account.email } : {}),
  permissions,
  ...(readOnly ? { read_only: true } : {}),
})

export const getNewAdminConflict = (
  username: string,
  accounts: readonly UserAccount[],
  admins: readonly AdminAccount[],
  localAdmins: readonly LocalAdmin[] = [],
  replacing = '',
): string | null => {
  if (isReservedUsername(username) || PROTECTED_USERNAMES.includes(username.toLowerCase())) {
    return 'admin_control.username_reserved'
  }
  if (
    !sameUsername(username, replacing) &&
    localAdmins.some((local) => sameUsername(local.username, username))
  ) {
    return 'admin_control.username_local_admin'
  }
  const admin = admins.find((candidate) => sameUsername(candidate.username, username))

  if (admin || accounts.some((account) => sameUsername(account.username, username))) {
    return 'users.username_already_exists'
  }
  return null
}

const NEW_ADMIN_FIELD_ISSUES: Partial<
  Record<AdminErrorCode, { field: NewAdminField; message: string }>
> = {
  username_taken: { field: 'username', message: 'users.username_already_exists' },
  local_account: { field: 'username', message: 'admin_control.username_local_admin' },
  protected_account: { field: 'username', message: 'admin_control.username_reserved' },
  invalid_mail: { field: 'email', message: 'users.email_invalid' },
}

export const getNewAdminFieldIssue = (
  error: unknown,
): { field: NewAdminField; message: string } | null => {
  const code = getAdminErrorCode(error)
  return (code && NEW_ADMIN_FIELD_ISSUES[code]) ?? null
}

export const applyAdminAccess = (
  control: AdminControl,
  username: string,
  granted: readonly AdminGrant[],
  readOnly: boolean,
): AdminControl => {
  const key = username.toLowerCase()
  const permissions = sortPermissions(granted)
  const wanted = new Set<DomainGroup['permission']>(permissions)
  if (readOnly) {
    wanted.add(READ_ONLY)
  }
  const ownGroups = new Set(Object.values(control.groups).map((group) => group.toLowerCase()))
  const groupOf = (permission: DomainGroup['permission']) =>
    permission === SUPERADMIN ? undefined : control.groups[permission]
  const target = control.admins.find((admin) => admin.username.toLowerCase() === key)

  if (!target || target.permissions.includes(SUPERADMIN)) {
    return control
  }
  return {
    ...control,
    admins: control.admins.map((admin) =>
      admin === target
        ? {
            ...admin,
            permissions,
            readOnly,
            groups: [
              ...admin.groups.filter((group) => !ownGroups.has(group.toLowerCase())),
              ...[...wanted].flatMap((permission) => groupOf(permission) || []),
            ],
          }
        : admin,
    ),
    domainGroups: control.domainGroups.map((group) => {
      if (group.permission === SUPERADMIN || group.members === null) {
        return group
      }
      const others = group.members.filter((member) => member.toLowerCase() !== key)
      return wanted.has(group.permission)
        ? { ...group, exists: true, members: [...others, target.username] }
        : { ...group, members: others }
    }),
  }
}
