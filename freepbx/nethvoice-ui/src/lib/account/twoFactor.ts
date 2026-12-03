//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { encode } from 'uqr'
import { apiV2, unwrap } from '@/lib/api/v2'
import { getApiErrorType, getFieldErrors, isApiError } from '@/lib/api/errors'

export const TWO_FACTOR_KEY = 'twoFactor'

export const OTP_MAX_LENGTH = 64

export type TwoFactorSetup = { url: string; key: string }

export type TwoFactorField = 'otp' | 'password'

export type TwoFactorFailure =
  | { kind: 'field'; field: TwoFactorField; message: string }
  | { kind: 'locked' }
  | { kind: 'setup_required' }
  | { kind: 'other' }

const StatusSchema = v.object({ enabled: v.boolean() })

const SetupSchema = v.object({
  url: v.pipe(v.string(), v.nonEmpty()),
  key: v.pipe(v.string(), v.nonEmpty()),
})

const EnabledSchema = v.object({ recovery_codes: v.array(v.string()) })

const FIELD_MESSAGES: Record<string, Record<string, string>> = {
  otp: { invalid_otp: 'account.two_factor.invalid_otp' },
  password: { incorrect_password: 'account.two_factor.incorrect_password' },
}

export const validateOtp = (otp: string): string =>
  otp.trim() === '' ? 'account.two_factor.code_required' : ''

export const validatePassword = (password: string): string =>
  password === '' ? 'account.two_factor.password_required' : ''

export const getQrCode = (text: string): { size: number; path: string } => {
  const { data } = encode(text, { ecc: 'M', border: 0 })
  const path = data
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')))
    .join('')

  return { size: data.length, path }
}

export const getTwoFactorFailure = (error: unknown): TwoFactorFailure => {
  if (!isApiError(error)) {
    return { kind: 'other' }
  }
  const fields = getFieldErrors(error)

  for (const field of ['otp', 'password'] as const) {
    const message = fields[field] ? FIELD_MESSAGES[field][fields[field]] : undefined

    if (message) {
      return { kind: 'field', field, message }
    }
  }
  if (error.status === 429) {
    return { kind: 'locked' }
  }
  if (error.status === 409 && getApiErrorType(error) === 'setup_required') {
    return { kind: 'setup_required' }
  }
  return { kind: 'other' }
}

export const getTwoFactorStatus = async (signal?: AbortSignal): Promise<boolean> =>
  v.parse(StatusSchema, unwrap(await apiV2.GET('/me/two-factor', { signal })).two_factor).enabled

export const startTwoFactorSetup = async (): Promise<TwoFactorSetup> =>
  v.parse(SetupSchema, unwrap(await apiV2.POST('/me/two-factor/setup')).setup)

export const enableTwoFactor = async (otp: string): Promise<string[]> =>
  v.parse(EnabledSchema, unwrap(await apiV2.PUT('/me/two-factor', { body: { otp: otp.trim() } })))
    .recovery_codes

export const disableTwoFactor = async (password: string, otp: string): Promise<void> => {
  await apiV2.DELETE('/me/two-factor', { body: { password, otp: otp.trim() } })
}
