//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import { ApiError } from '@/lib/api/errors'
import { getChangeOwnPasswordFailure, getChangeOwnPasswordIssues } from './password'

const invalid = (key: string, message: string) => ({
  code: 400,
  message: 'validation failed',
  data: { type: 'validation_error', errors: [{ key, message }] },
})

const failure = (code: number, type: string) => ({ code, message: type, data: { type } })

const apiError = (status: number, body: unknown) =>
  new ApiError({ status, method: 'POST', url: '/freepbx/rest/v2/me/password', body })

const form = (currentPassword: string, newPassword: string, confirmPassword = newPassword) => ({
  currentPassword,
  newPassword,
  confirmPassword,
})

describe('own password change', () => {
  it('asks for every field', () => {
    expect(getChangeOwnPasswordIssues(form('', '', ''))).toEqual({
      currentPassword: 'account.current_password_required',
      newPassword: 'account.new_password_required',
      confirmPassword: 'account.confirm_password_required',
    })
  })

  it('follows the password rules of the user domain', () => {
    for (const weak of ['Sh-1a', 'alllowercase-1', 'ALLUPPERCASE-1', 'NoDigits-here', 'NoSym123']) {
      expect(getChangeOwnPasswordIssues(form('Current-pass-1', weak)).newPassword).toBe(
        'account.new_password_requirements_not_met',
      )
    }
    expect(getChangeOwnPasswordIssues(form('Current-pass-1', 'Brand-new-2'))).toEqual({})
  })

  it('wants matching passwords and a new one', () => {
    expect(
      getChangeOwnPasswordIssues(form('Current-pass-1', 'Brand-new-2', 'Brand-new-3')),
    ).toEqual({ confirmPassword: 'account.passwords_do_not_match' })
    expect(getChangeOwnPasswordIssues(form('Current-pass-1', 'Current-pass-1'))).toEqual({
      newPassword: 'account.new_password_must_be_different_from_current',
    })
  })

  it('puts the errors of the server on their fields', () => {
    expect(
      getChangeOwnPasswordFailure(apiError(400, invalid('current_password', 'incorrect_password'))),
    ).toEqual({
      kind: 'field',
      field: 'currentPassword',
      message: 'account.current_password_incorrect_password',
    })
    for (const code of [
      'password_same',
      'password_complexity',
      'password_history',
      'password_minimum_age',
      'password_rejected',
    ]) {
      expect(getChangeOwnPasswordFailure(apiError(400, invalid('new_password', code)))).toEqual({
        kind: 'field',
        field: 'newPassword',
        message: `account.new_${code}`,
      })
    }
    expect(
      getChangeOwnPasswordFailure(apiError(409, failure(409, 'domain_not_manageable'))),
    ).toEqual({
      kind: 'other',
    })
    expect(getChangeOwnPasswordFailure(apiError(429, failure(429, 'too_many_attempts')))).toEqual({
      kind: 'other',
    })
    expect(getChangeOwnPasswordFailure(new TypeError('Failed to fetch'))).toEqual({ kind: 'other' })
  })
})
