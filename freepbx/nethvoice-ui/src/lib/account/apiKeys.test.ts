//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import { ApiError } from '@/lib/api/errors'
import {
  canRemoveApiKey,
  emptyApiKeyForm,
  filterApiKeys,
  getApiKeyCreateFailure,
  getApiKeyStatus,
  maskApiKey,
  sortApiKeys,
  toCreateApiKeyBody,
  validateApiKeyForm,
  type ApiKey,
} from './apiKeys'

const NOW = Date.parse('2026-11-30T12:00:00Z')

const key = (name: string, overrides: Partial<ApiKey> = {}): ApiKey => ({
  id: `${name}-id`,
  name,
  key_public: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5',
  mode: 'read',
  expires_at: '2027-01-01T00:00:00Z',
  last_used_at: null,
  last_used_ip: null,
  revoked_at: null,
  created_at: '2026-11-01T00:00:00Z',
  ...overrides,
})

const invalid = (key: string, message: string) => ({
  code: 400,
  message: 'validation failed',
  data: { type: 'validation_error', errors: [{ key, message }] },
})

const apiError = (status: number, body: unknown) =>
  new ApiError({ status, method: 'POST', url: '/freepbx/rest/v2/me/api-keys', body })

describe('getApiKeyStatus', () => {
  it('tells active, expired and revoked keys apart', () => {
    expect(getApiKeyStatus(key('a'), NOW)).toBe('active')
    expect(getApiKeyStatus(key('a', { expires_at: '2026-11-30T12:00:00Z' }), NOW)).toBe('expired')
    expect(
      getApiKeyStatus(
        key('a', { expires_at: '2020-01-01T00:00:00Z', revoked_at: '2019-01-01T00:00:00Z' }),
        NOW,
      ),
    ).toBe('revoked')
  })
})

describe('sortApiKeys and filterApiKeys', () => {
  const keys = [
    key('Revoked', { revoked_at: '2026-11-02T00:00:00Z' }),
    key('Expired', { expires_at: '2026-11-02T00:00:00Z' }),
    key('Billing', { last_used_at: '2026-11-29T00:00:00Z', mode: 'write' }),
    key('Alpha', { key_public: 'ffffffffffffffffffffffffffffff' }),
  ]

  it('puts the active keys first, the most recently used first', () => {
    expect(sortApiKeys(keys, 'status', false, NOW).map((k) => k.name)).toEqual([
      'Billing',
      'Alpha',
      'Expired',
      'Revoked',
    ])
    expect(sortApiKeys(keys, 'name', true, NOW).map((k) => k.name)).toEqual([
      'Revoked',
      'Expired',
      'Billing',
      'Alpha',
    ])
    expect(sortApiKeys(keys, 'mode', true, NOW)[0].name).toBe('Billing')
  })

  it('filters on the name and the public part', () => {
    expect(filterApiKeys(keys, 'bill').map((k) => k.name)).toEqual(['Billing'])
    expect(filterApiKeys(keys, 'nvk_ffff').map((k) => k.name)).toEqual(['Alpha'])
    expect(filterApiKeys(keys, '')).toHaveLength(4)
  })

  it('masks the key after 12 characters', () => {
    expect(maskApiKey(key('a'))).toBe('nvk_a1b2c3d4e5f6…')
  })
})

describe('the create form', () => {
  it('starts with read-only access for 90 days', () => {
    expect(emptyApiKeyForm()).toEqual({ name: '', mode: 'read', expiresInDays: '90', password: '' })
  })

  it('validates every field', () => {
    expect(validateApiKeyForm(emptyApiKeyForm())).toEqual({
      name: 'settings.api_keys.name_required',
      password: 'settings.api_keys.password_required',
    })
    expect(
      validateApiKeyForm({
        name: 'x'.repeat(101),
        mode: 'read',
        expiresInDays: '366',
        password: 'p',
      }),
    ).toEqual({
      name: 'settings.api_keys.name_too_long',
      expiresInDays: 'settings.api_keys.expires_in_days_invalid',
    })
    for (const days of ['0', '1.5', '', 'ten']) {
      expect(
        validateApiKeyForm({ name: 'CRM', mode: 'write', expiresInDays: days, password: 'p' }),
      ).toEqual({ expiresInDays: 'settings.api_keys.expires_in_days_invalid' })
    }
    expect(
      validateApiKeyForm({ name: ' CRM ', mode: 'write', expiresInDays: '365', password: 'p' }),
    ).toEqual({})
  })

  it('sends the trimmed name and the days as a number', () => {
    expect(
      toCreateApiKeyBody({ name: ' CRM ', mode: 'write', expiresInDays: ' 30 ', password: ' p ' }),
    ).toEqual({ name: 'CRM', mode: 'write', expires_in_days: 30, password: ' p ' })
  })

  it('maps the errors of the server', () => {
    expect(
      getApiKeyCreateFailure(apiError(400, invalid('password', 'incorrect_password'))),
    ).toEqual({ fields: { password: 'settings.api_keys.incorrect_password' }, limit: null })
    expect(
      getApiKeyCreateFailure(apiError(400, invalid('expires_in_days', 'out_of_range'))),
    ).toEqual({
      fields: { expiresInDays: 'settings.api_keys.expires_in_days_invalid' },
      limit: null,
    })
    expect(getApiKeyCreateFailure(apiError(400, invalid('mode', 'write_not_allowed')))).toEqual({
      fields: { mode: 'settings.api_keys.write_not_allowed' },
      limit: null,
    })
    expect(getApiKeyCreateFailure(apiError(400, invalid('name', 'too_long')))).toEqual({
      fields: { name: 'settings.api_keys.name_too_long' },
      limit: null,
    })
    expect(getApiKeyCreateFailure(apiError(400, invalid('name', 'already_exists')))).toEqual({
      fields: { name: 'settings.api_keys.name_in_use' },
      limit: null,
    })
    expect(
      getApiKeyCreateFailure(
        apiError(409, {
          code: 409,
          message: 'You have reached the maximum number of API keys',
          data: { type: 'max_keys_reached', details: { limit: 5 } },
        }),
      ),
    ).toEqual({ fields: {}, limit: 5 })
    expect(getApiKeyCreateFailure(apiError(400, invalid('name', 'unknown')))).toEqual({
      fields: {},
      limit: null,
    })
    expect(getApiKeyCreateFailure(new TypeError('Failed to fetch'))).toEqual({
      fields: {},
      limit: null,
    })
  })
})

describe('removing keys', () => {
  it('removes only the keys that are no longer valid', () => {
    expect(canRemoveApiKey(key('active'), NOW)).toBe(false)
    expect(canRemoveApiKey(key('expired', { expires_at: '2026-11-01T00:00:00Z' }), NOW)).toBe(true)
    expect(canRemoveApiKey(key('revoked', { revoked_at: '2026-11-20T00:00:00Z' }), NOW)).toBe(true)
  })
})
