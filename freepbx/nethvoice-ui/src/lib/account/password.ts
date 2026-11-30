//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { api } from '@/lib/api/client'
import { isApiError } from '@/lib/api/errors'
import { parseUsersDomain, type UsersDomain } from '@/lib/users/accounts'
import { isValidPassword, PASSWORD_MIN_LENGTH, PASSWORD_RULES } from '@/lib/users/password'

export const OWN_PASSWORD_KEY = 'ownPassword'

export { PASSWORD_MIN_LENGTH, PASSWORD_RULES }

export const ChangeOwnPasswordSchema = v.pipe(
  v.object({
    currentPassword: v.pipe(v.string(), v.nonEmpty('account.current_password_required')),
    newPassword: v.pipe(
      v.string(),
      v.nonEmpty('account.new_password_required'),
      v.check(isValidPassword, 'account.new_password_requirements_not_met'),
    ),
    confirmPassword: v.pipe(v.string(), v.nonEmpty('account.confirm_password_required')),
  }),
  v.forward(
    v.partialCheck(
      [['newPassword'], ['confirmPassword']],
      (input) => input.newPassword === input.confirmPassword,
      'account.passwords_do_not_match',
    ),
    ['confirmPassword'],
  ),
  v.forward(
    v.partialCheck(
      [['currentPassword'], ['newPassword']],
      (input) => input.currentPassword !== input.newPassword,
      'account.new_password_must_be_different_from_current',
    ),
    ['newPassword'],
  ),
)

export type ChangeOwnPasswordForm = v.InferOutput<typeof ChangeOwnPasswordSchema>

export type ChangeOwnPasswordField = keyof ChangeOwnPasswordForm

export type ChangeOwnPasswordFailure =
  { kind: 'field'; field: ChangeOwnPasswordField; message: string } | { kind: 'other' }

const NEW_PASSWORD_CODES = [
  'password_same',
  'password_complexity',
  'password_history',
  'password_minimum_age',
  'password_rejected',
]

export const getChangeOwnPasswordIssues = (
  form: ChangeOwnPasswordForm,
): Partial<Record<ChangeOwnPasswordField, string>> => {
  const result = v.safeParse(ChangeOwnPasswordSchema, form)
  const issues: Partial<Record<ChangeOwnPasswordField, string>> = {}

  if (result.success) {
    return issues
  }

  for (const issue of result.issues) {
    const field = issue.path?.[0].key

    if (
      (field === 'currentPassword' || field === 'newPassword' || field === 'confirmPassword') &&
      !issues[field]
    ) {
      issues[field] = issue.message
    }
  }
  return issues
}

export const getChangeOwnPasswordFailure = (error: unknown): ChangeOwnPasswordFailure => {
  if (!isApiError(error)) {
    return { kind: 'other' }
  }
  const body =
    typeof error.body === 'object' && error.body !== null
      ? (error.body as Record<string, unknown>)
      : {}
  const code = typeof body.code === 'string' ? body.code : ''

  if (error.status === 400 && code === 'incorrect_password') {
    return {
      kind: 'field',
      field: 'currentPassword',
      message: 'account.current_password_incorrect_password',
    }
  }
  if (error.status === 422 && NEW_PASSWORD_CODES.includes(code)) {
    return { kind: 'field', field: 'newPassword', message: `account.new_${code}` }
  }
  return { kind: 'other' }
}

export const getOwnPasswordStatus = async (signal?: AbortSignal): Promise<UsersDomain> => {
  const { data } = await api.GET('/me/password', { signal })

  return parseUsersDomain(data)
}

export const changeOwnPassword = async (form: ChangeOwnPasswordForm): Promise<void> => {
  await api.POST('/me/change-password', {
    body: { current_password: form.currentPassword, new_password: form.newPassword },
  })
}
