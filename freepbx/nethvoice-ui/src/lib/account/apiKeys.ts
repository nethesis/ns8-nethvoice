//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { api } from '@/lib/api/client'
import { isApiError } from '@/lib/api/errors'
import type { components } from '@/lib/api/schema'
import { matchesText } from '@/lib/common'
import { type FieldIssues, validateForm } from '@/lib/integrations/validation'

export const API_KEYS_KEY = 'apiKeys'

export const API_KEY_PREFIX = 'nvk_'

export const API_KEY_NAME_MAX_LENGTH = 100

export const API_KEY_DEFAULT_DAYS = 90

export const API_KEY_MAX_DAYS = 365

export type ApiKey = components['schemas']['ApiKey']

export type ApiKeyMode = components['schemas']['ApiKeyMode']

export type ApiKeyStatus = 'active' | 'expired' | 'revoked'

export type ApiKeySortKey = 'name' | 'mode' | 'last_used_at' | 'expires_at' | 'status'

export type ApiKeyForm = {
  name: string
  mode: ApiKeyMode
  expiresInDays: string
  password: string
}

export type ApiKeyFormField = keyof ApiKeyForm

export type ApiKeyCreateFailure = {
  fields: Partial<Record<ApiKeyFormField, string>>
  limit: number | null
}

const STATUS_RANK: Record<ApiKeyStatus, number> = { active: 0, expired: 1, revoked: 2 }

const SERVER_FIELDS: Record<string, ApiKeyFormField> = {
  name: 'name',
  mode: 'mode',
  expires_in_days: 'expiresInDays',
  password: 'password',
}

const SERVER_FIELD_CODES = [
  'name_required',
  'name_too_long',
  'mode_required',
  'write_not_allowed',
  'expires_in_days_invalid',
  'password_required',
  'incorrect_password',
]

const ApiKeySchema = v.object({
  id: v.string(),
  name: v.string(),
  key_public: v.string(),
  mode: v.picklist(['read', 'write']),
  expires_at: v.string(),
  last_used_at: v.nullable(v.string()),
  last_used_ip: v.nullable(v.string()),
  revoked_at: v.nullable(v.string()),
  created_at: v.string(),
})

const ApiKeyListSchema = v.object({ api_keys: v.array(ApiKeySchema) })

const CreatedApiKeySchema = v.object({ ...ApiKeySchema.entries, token: v.string() })

const ApiKeyFormSchema = v.object({
  name: v.pipe(
    v.string(),
    v.trim(),
    v.nonEmpty('settings.api_keys.name_required'),
    v.check(
      (value) => [...value].length <= API_KEY_NAME_MAX_LENGTH,
      'settings.api_keys.name_too_long',
    ),
  ),
  mode: v.picklist(['read', 'write'], 'settings.api_keys.mode_required'),
  expiresInDays: v.pipe(
    v.string(),
    v.trim(),
    v.check(
      (value) => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= API_KEY_MAX_DAYS,
      'settings.api_keys.expires_in_days_invalid',
    ),
  ),
  password: v.pipe(v.string(), v.nonEmpty('settings.api_keys.password_required')),
})

export const emptyApiKeyForm = (): ApiKeyForm => ({
  name: '',
  mode: 'read',
  expiresInDays: String(API_KEY_DEFAULT_DAYS),
  password: '',
})

export const validateApiKeyForm = (form: ApiKeyForm): FieldIssues =>
  validateForm(ApiKeyFormSchema, form)

export const getApiKeyStatus = (key: ApiKey, now = Date.now()): ApiKeyStatus => {
  if (key.revoked_at) {
    return 'revoked'
  }
  return Date.parse(key.expires_at) <= now ? 'expired' : 'active'
}

export const maskApiKey = (key: ApiKey): string =>
  `${API_KEY_PREFIX}${key.key_public.slice(0, 12)}…`

export const filterApiKeys = (keys: ApiKey[], filter: string): ApiKey[] =>
  keys.filter((key) => matchesText(filter, key.name, key.key_public, maskApiKey(key)))

const sortValue = (key: ApiKey, sortKey: ApiKeySortKey, now: number): string | number => {
  switch (sortKey) {
    case 'mode':
      return key.mode
    case 'status':
      return STATUS_RANK[getApiKeyStatus(key, now)]
    case 'last_used_at':
      return key.last_used_at ? Date.parse(key.last_used_at) : 0
    case 'expires_at':
      return Date.parse(key.expires_at)
    default:
      return key.name.toLocaleLowerCase()
  }
}

export const sortApiKeys = (
  keys: ApiKey[],
  sortKey: ApiKeySortKey,
  descending: boolean,
  now = Date.now(),
): ApiKey[] => {
  const direction = descending ? -1 : 1

  return [...keys].sort((a, b) => {
    const first = sortValue(a, sortKey, now)
    const second = sortValue(b, sortKey, now)

    if (first !== second) {
      return first < second ? -direction : direction
    }
    const lastUsed =
      (b.last_used_at ? Date.parse(b.last_used_at) : 0) -
      (a.last_used_at ? Date.parse(a.last_used_at) : 0)

    return lastUsed || a.name.localeCompare(b.name)
  })
}

export const toCreateApiKeyBody = (form: ApiKeyForm): components['schemas']['ApiKeyCreate'] => ({
  name: form.name.trim(),
  mode: form.mode,
  expires_in_days: Number(form.expiresInDays.trim()),
  password: form.password,
})

const readBody = (error: unknown): Record<string, unknown> =>
  isApiError(error) && typeof error.body === 'object' && error.body !== null
    ? (error.body as Record<string, unknown>)
    : {}

export const getApiKeyCreateFailure = (error: unknown): ApiKeyCreateFailure => {
  const body = readBody(error)
  const field = typeof body.field === 'string' ? SERVER_FIELDS[body.field] : undefined
  const code = typeof body.code === 'string' ? body.code : ''

  if (isApiError(error) && error.status === 400 && field && SERVER_FIELD_CODES.includes(code)) {
    return { fields: { [field]: `settings.api_keys.${code}` }, limit: null }
  }
  if (isApiError(error) && error.status === 409 && code === 'max_keys_reached') {
    const limit = Number(body.value)

    return { fields: {}, limit: Number.isInteger(limit) ? limit : null }
  }
  return { fields: {}, limit: null }
}

export const getApiKeys = async (signal?: AbortSignal): Promise<ApiKey[]> => {
  const { data } = await api.GET('/me/api-keys', { signal })

  return v.parse(ApiKeyListSchema, data).api_keys
}

export const createApiKey = async (form: ApiKeyForm): Promise<string> => {
  const { data } = await api.POST('/me/api-keys', { body: toCreateApiKeyBody(form) })

  return v.parse(CreatedApiKeySchema, data).token
}

export const revokeApiKey = async (id: string): Promise<void> => {
  await api.DELETE('/me/api-keys/{id}', { params: { path: { id } } })
}
