//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { encode } from 'uqr'
import { api } from '@/lib/api/client'
import { isApiError } from '@/lib/api/errors'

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
  const body =
    typeof error.body === 'object' && error.body !== null
      ? (error.body as Record<string, unknown>)
      : {}
  const code = typeof body.code === 'string' ? body.code : ''
  const field = body.field === 'otp' || body.field === 'password' ? body.field : null

  if (error.status === 400 && field && FIELD_MESSAGES[field][code]) {
    return { kind: 'field', field, message: FIELD_MESSAGES[field][code] }
  }
  if (error.status === 429) {
    return { kind: 'locked' }
  }
  if (error.status === 409 && code === 'setup_required') {
    return { kind: 'setup_required' }
  }
  return { kind: 'other' }
}

export const getTwoFactorStatus = async (signal?: AbortSignal): Promise<boolean> => {
  const { data } = await api.GET('/me/2fa', { signal })

  return v.parse(StatusSchema, data).enabled
}

export const startTwoFactorSetup = async (): Promise<TwoFactorSetup> => {
  const { data } = await api.POST('/me/2fa/setup')

  return v.parse(SetupSchema, data)
}

export const enableTwoFactor = async (otp: string): Promise<string[]> => {
  const { data } = await api.POST('/me/2fa/enable', { body: { otp: otp.trim() } })

  return v.parse(EnabledSchema, data).recovery_codes
}

export const disableTwoFactor = async (password: string, otp: string): Promise<void> => {
  await api.POST('/me/2fa/disable', { body: { password, otp: otp.trim() } })
}
