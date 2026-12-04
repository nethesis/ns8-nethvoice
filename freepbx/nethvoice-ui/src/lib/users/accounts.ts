//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { getApiErrorType, getFieldErrors, isApiError } from '@/lib/api/errors'
import { apiV2, unwrap } from '@/lib/api/v2'
import { isValidPassword } from '@/lib/users/createUser'

export const USERS_DOMAIN_KEY = 'usersDomain'

export const USER_ACCOUNTS_KEY = 'userAccounts'

export type UsersDomainReason = 'external' | 'unavailable'

export type UsersDomain = {
  manageable: boolean
  reason: UsersDomainReason | null
}

export type AdminAccess = 'superadmin' | 'full_access' | 'sections' | 'other_instance'

export type UserAccount = {
  username: string
  displayName: string
  mail: string
  locked: boolean | null
  domainAdmin: boolean | null
  adminAccess: AdminAccess | null
  readOnly: boolean | null
  member: boolean | null
}

export type AccountChanges = {
  display_name?: string
  mail?: string
  locked?: boolean
}

export const ACCOUNT_ERROR_CODES = [
  'invalid_request',
  'protected_account',
  'own_account',
  'domain_admin',
  'domain_not_manageable',
  'domain_unavailable',
  'password_complexity',
  'password_history',
  'password_same',
  'password_rejected',
  'invalid_mail',
  'invalid_display_name',
  'user_not_found',
  'superadmin_account',
  'nethvoice_admin',
  'not_instance_user',
  'display_name_too_long',
] as const

export type AccountErrorCode = (typeof ACCOUNT_ERROR_CODES)[number]

export type AccountRestriction =
  | 'own_account'
  | 'accounts_unavailable'
  | 'domain_admin'
  | 'superadmin_account'
  | 'nethvoice_admin'
  | 'not_instance_user'

export type DeleteAccountResult = {
  synchronized: boolean
  cleaned: boolean
}

const UsersDomainSchema = v.object({
  manageable: v.boolean(),
  reason: v.optional(v.nullable(v.picklist(['external', 'unavailable'])), null),
})

const AccountsSchema = v.array(
  v.object({
    username: v.pipe(v.string(), v.nonEmpty()),
    display_name: v.optional(v.nullable(v.string()), ''),
    mail: v.optional(v.nullable(v.string()), ''),
    locked: v.optional(v.nullable(v.boolean()), null),
    domain_admin: v.optional(v.nullable(v.boolean()), null),
    admin_access: v.optional(
      v.fallback(
        v.nullable(v.picklist(['superadmin', 'full_access', 'sections', 'other_instance'])),
        null,
      ),
      null,
    ),
    read_only: v.optional(v.nullable(v.boolean()), null),
    member: v.optional(v.nullable(v.boolean()), null),
  }),
)

const SyncResultSchema = v.object({ synchronized: v.nullable(v.boolean()) })

const DeleteResultSchema = v.object({ synchronized: v.boolean(), cleaned: v.boolean() })

export const parseUsersDomain = (raw: unknown): UsersDomain => {
  const domain = v.parse(UsersDomainSchema, raw)
  return { manageable: domain.manageable, reason: domain.manageable ? null : domain.reason }
}

export const parseUserAccounts = (raw: unknown): UserAccount[] =>
  v.parse(AccountsSchema, raw).map((account) => ({
    username: account.username,
    displayName: account.display_name ?? '',
    mail: account.mail ?? '',
    locked: account.locked,
    domainAdmin: account.domain_admin,
    adminAccess: account.admin_access,
    readOnly: account.read_only,
    member: account.member,
  }))

export const parseSyncResult = (raw: unknown): boolean | null => {
  const result = v.safeParse(SyncResultSchema, raw)
  return result.success ? result.output.synchronized : false
}

export const parseDeleteResult = (raw: unknown): DeleteAccountResult => {
  const result = v.safeParse(DeleteResultSchema, raw)
  return result.success ? result.output : { synchronized: false, cleaned: false }
}

export const getUsersDomain = async (): Promise<UsersDomain> =>
  parseUsersDomain(unwrap(await apiV2.GET('/user-domain')))

export const getUserAccounts = async (): Promise<UserAccount[]> =>
  parseUserAccounts(
    v.parse(v.object({ accounts: v.unknown() }), unwrap(await apiV2.GET('/user-domain/accounts')))
      .accounts,
  )

export const changeAccountPassword = async (username: string, password: string): Promise<void> => {
  await apiV2.PUT('/users/{username}/account/password', {
    params: { path: { username } },
    body: { password },
  })
}

export const updateAccount = async (
  username: string,
  changes: AccountChanges,
): Promise<boolean | null> =>
  parseSyncResult(
    unwrap(
      await apiV2.PATCH('/users/{username}/account', {
        params: { path: { username } },
        body: changes,
      }),
    ),
  )

export const deleteAccount = async (username: string): Promise<DeleteAccountResult> =>
  parseDeleteResult(
    unwrap(await apiV2.DELETE('/users/{username}/account', { params: { path: { username } } })),
  )

export const findAccount = (accounts: UserAccount[], username: string): UserAccount | undefined =>
  accounts.find((account) => account.username.toLowerCase() === username.toLowerCase())

export const getAccountErrorCode = (error: unknown): AccountErrorCode | null => {
  if (!isApiError(error) || error.status < 400 || error.status >= 500) {
    return null
  }
  const body = error.body
  const legacyCode =
    typeof body === 'object' && body !== null && 'code' in body
      ? (body as { code: unknown }).code
      : null
  const type = getApiErrorType(error)
  const candidates = [
    legacyCode,
    type === 'bad_request' ? 'invalid_request' : type,
    ...Object.values(getFieldErrors(error)),
  ]

  return (
    ACCOUNT_ERROR_CODES.find((known) => candidates.some((candidate) => candidate === known)) ?? null
  )
}

export const isAccountMissing = (error: unknown): boolean =>
  getAccountErrorCode(error) === 'user_not_found'

export const getAccountRestriction = ({
  username,
  signedInUsername,
  isSuperadmin,
  account,
  accountsLoaded = true,
  mainExtension,
}: {
  username: string
  signedInUsername: string
  isSuperadmin: boolean
  account?: UserAccount
  accountsLoaded?: boolean
  mainExtension?: string
}): AccountRestriction | null => {
  if (username.toLowerCase() === signedInUsername.toLowerCase()) {
    return 'own_account'
  }
  if (!accountsLoaded) {
    return 'accounts_unavailable'
  }
  if (account?.domainAdmin === true) {
    return 'domain_admin'
  }
  if (account?.adminAccess === 'superadmin' || account?.adminAccess === 'other_instance') {
    return 'superadmin_account'
  }
  if (
    !isSuperadmin &&
    (account?.adminAccess === 'sections' || account?.adminAccess === 'full_access')
  ) {
    return 'nethvoice_admin'
  }
  if (!isSuperadmin && (account?.member === false || (!account?.member && mainExtension === ''))) {
    return 'not_instance_user'
  }
  return null
}

export const isPbxAdministrator = (access: AdminAccess | null | undefined): boolean =>
  access === 'superadmin' || access === 'full_access' || access === 'sections'

export const splitDisplayName = (displayName: string): { name: string; surname: string } => {
  const words = displayName.trim().split(/\s+/).filter(Boolean)

  if (words.length < 2) {
    return { name: words[0] ?? '', surname: '' }
  }
  return { name: words.slice(0, -1).join(' '), surname: words.at(-1) ?? '' }
}

export const getAccountChanges = (
  current: { displayName: string; mail: string; locked: boolean },
  next: { displayName: string; mail: string; locked: boolean },
): AccountChanges => {
  const changes: AccountChanges = {}

  if (next.displayName.trim() !== current.displayName.trim()) {
    changes.display_name = next.displayName.trim()
  }
  if (next.mail.trim() !== current.mail.trim()) {
    changes.mail = next.mail.trim()
  }
  if (next.locked !== current.locked) {
    changes.locked = next.locked
  }
  return changes
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export const EmailSchema = v.pipe(
  v.string(),
  v.trim(),
  v.check((value) => value === '' || EMAIL_REGEX.test(value), 'users.email_invalid'),
)

export const ChangePasswordSchema = v.pipe(
  v.object({
    password: v.pipe(
      v.string(),
      v.nonEmpty('users.password_required'),
      v.check(isValidPassword, 'users.password_invalid'),
    ),
    confirmPassword: v.pipe(v.string(), v.nonEmpty('users.confirm_password_required')),
  }),
  v.forward(
    v.partialCheck(
      [['password'], ['confirmPassword']],
      (input) => input.password === input.confirmPassword,
      'users.passwords_do_not_match',
    ),
    ['confirmPassword'],
  ),
)
