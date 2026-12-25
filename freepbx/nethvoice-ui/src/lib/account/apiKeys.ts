//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { apiV2, unwrap } from '@/lib/api/v2'
import { getApiErrorType, getFieldErrors, isApiError } from '@/lib/api/errors'
import type { components } from '@/lib/api/schema-v2'
import { matchesText } from '@/lib/common'
import { type FieldIssues, validateForm } from '@/lib/integrations/validation'

export const API_KEYS_KEY = 'apiKeys'

export const API_KEY_PREFIX = 'nvk_'

export const API_KEY_NAME_MAX_LENGTH = 100

export const API_KEY_DEFAULT_DAYS = 90

export const API_KEY_MAX_DAYS = 365

export type ApiKey = v.InferOutput<typeof ApiKeySchema>

export type ApiKeyMode = ApiKey['mode']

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

const SERVER_FIELD_CODES: Record<ApiKeyFormField, Record<string, string>> = {
  name: {
    required: 'name_required',
    too_long: 'name_too_long',
    invalid_format: 'name_too_long',
    already_exists: 'name_in_use',
  },
  mode: {
    required: 'mode_required',
    invalid_format: 'mode_required',
    write_not_allowed: 'write_not_allowed',
  },
  expiresInDays: {
    invalid_format: 'expires_in_days_invalid',
    out_of_range: 'expires_in_days_invalid',
  },
  password: { required: 'password_required', incorrect_password: 'incorrect_password' },
}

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

export const toCreateApiKeyBody = (
  form: ApiKeyForm,
): components['schemas']['V2AccountApiKeyCreate'] => ({
  name: form.name.trim(),
  mode: form.mode,
  expires_in_days: Number(form.expiresInDays.trim()),
  password: form.password,
})

const readLimit = (error: unknown): number | null => {
  const body = isApiError(error) ? error.body : null
  const data =
    typeof body === 'object' && body !== null ? (body as { data?: unknown }).data : undefined
  const details =
    typeof data === 'object' && data !== null ? (data as { details?: unknown }).details : undefined
  const limit =
    typeof details === 'object' && details !== null
      ? Number((details as { limit?: unknown }).limit)
      : Number.NaN

  return Number.isInteger(limit) ? limit : null
}

export const getApiKeyCreateFailure = (error: unknown): ApiKeyCreateFailure => {
  const fields: Partial<Record<ApiKeyFormField, string>> = {}

  for (const [key, code] of Object.entries(getFieldErrors(error))) {
    const field = SERVER_FIELDS[key]
    const message = field ? SERVER_FIELD_CODES[field][code] : undefined

    if (field && message && !fields[field]) {
      fields[field] = `settings.api_keys.${message}`
    }
  }
  if (Object.keys(fields).length > 0) {
    return { fields, limit: null }
  }
  if (isApiError(error) && error.status === 409 && getApiErrorType(error) === 'max_keys_reached') {
    return { fields: {}, limit: readLimit(error) }
  }
  return { fields: {}, limit: null }
}

export const getApiKeys = async (signal?: AbortSignal): Promise<ApiKey[]> =>
  v.parse(ApiKeyListSchema, unwrap(await apiV2.GET('/me/api-keys', { signal }))).api_keys

export const createApiKey = async (form: ApiKeyForm): Promise<string> =>
  v.parse(
    CreatedApiKeySchema,
    unwrap(await apiV2.POST('/me/api-keys', { body: toCreateApiKeyBody(form) })).api_key,
  ).token

export const revokeApiKey = async (id: string): Promise<void> => {
  await apiV2.PATCH('/me/api-keys/{id}', { params: { path: { id } }, body: { revoked: true } })
}

export const removeApiKey = async (id: string): Promise<void> => {
  await apiV2.DELETE('/me/api-keys/{id}', { params: { path: { id } } })
}

export const canRemoveApiKey = (key: ApiKey, now = Date.now()): boolean =>
  getApiKeyStatus(key, now) !== 'active'
