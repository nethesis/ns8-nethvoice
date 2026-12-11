//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import { ApiError } from '@/lib/api/errors'
import { getQrCode, getTwoFactorFailure, validateOtp, validatePassword } from './twoFactor'

const invalid = (key: string, message: string) => ({
  code: 400,
  message: 'validation failed',
  data: { type: 'validation_error', errors: [{ key, message }] },
})

const failure = (code: number, type: string) => ({ code, message: type, data: { type } })

const apiError = (status: number, body: unknown) =>
  new ApiError({ status, method: 'POST', url: '/freepbx/rest/v2/me/two-factor', body })

describe('two-factor authentication', () => {
  it('draws the QR code as one path of dark modules', () => {
    const qr = getQrCode('otpauth://totp/NethVoice:alice?secret=JBSWY3DPEHPK3PXP&digits=6')

    expect(qr.size).toBeGreaterThanOrEqual(21)
    expect(qr.path).toMatch(/^(M\d+ \d+h1v1h-1z)+$/)
    expect(qr.path.startsWith('M0 0h1v1h-1z')).toBe(true)
  })

  it('validates the code and the password', () => {
    expect(validateOtp(' ')).toBe('account.two_factor.code_required')
    expect(validateOtp('123456')).toBe('')
    expect(validatePassword('')).toBe('account.two_factor.password_required')
    expect(validatePassword(' ')).toBe('')
  })

  it('maps the errors of the server', () => {
    expect(getTwoFactorFailure(apiError(400, invalid('otp', 'invalid_otp')))).toEqual({
      kind: 'field',
      field: 'otp',
      message: 'account.two_factor.invalid_otp',
    })
    expect(getTwoFactorFailure(apiError(400, invalid('password', 'incorrect_password')))).toEqual({
      kind: 'field',
      field: 'password',
      message: 'account.two_factor.incorrect_password',
    })
    expect(getTwoFactorFailure(apiError(429, failure(429, 'too_many_attempts')))).toEqual({
      kind: 'locked',
    })
    expect(getTwoFactorFailure(apiError(409, failure(409, 'setup_required')))).toEqual({
      kind: 'setup_required',
    })
    expect(getTwoFactorFailure(apiError(409, failure(409, 'already_enabled')))).toEqual({
      kind: 'already_enabled',
    })
    expect(getTwoFactorFailure(apiError(400, failure(400, 'bad_request')))).toEqual({
      kind: 'other',
    })
    expect(getTwoFactorFailure(new TypeError('Failed to fetch'))).toEqual({ kind: 'other' })
  })
})
