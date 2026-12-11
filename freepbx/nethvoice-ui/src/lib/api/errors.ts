//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

export type ApiErrorDetails = {
  status: number
  method: string
  url: string
  body: unknown
}

export class ApiError extends Error {
  readonly status: number
  readonly method: string
  readonly url: string
  readonly body: unknown

  constructor(details: ApiErrorDetails) {
    super(getApiErrorMessage(details.body) || `Request failed with status code ${details.status}`)
    this.name = 'ApiError'
    this.status = details.status
    this.method = details.method
    this.url = details.url
    this.body = details.body
  }
}

export const isApiError = (error: unknown): error is ApiError => error instanceof ApiError

const MAX_MESSAGE_LENGTH = 300
const MAX_DEPTH = 3
const MESSAGE_KEYS = ['message', 'error', 'errors', 'title', 'detail', 'status', 'result']

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const toPlainText = (text: string): string =>
  text
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const truncate = (text: string): string =>
  text.length > MAX_MESSAGE_LENGTH ? `${text.slice(0, MAX_MESSAGE_LENGTH - 1).trimEnd()}…` : text

const readText = (value: unknown): string[] => {
  if (typeof value !== 'string') {
    return []
  }
  const text = toPlainText(value)

  return text && !/^(true|false)$/i.test(text) ? [text] : []
}

const readMessages = (value: unknown, depth: number): string[] => {
  if (depth > MAX_DEPTH) {
    return []
  }

  if (Array.isArray(value)) {
    return value.flatMap((item) => readMessages(item, depth + 1))
  }

  if (isRecord(value)) {
    for (const key of MESSAGE_KEYS) {
      const messages =
        key === 'errors' ? readFieldErrors(value[key], depth + 1) : readText(value[key])

      if (messages.length) {
        return messages
      }
    }
    return []
  }
  return readText(value)
}

const readFieldErrors = (value: unknown, depth: number): string[] => {
  if (!isRecord(value)) {
    return readMessages(value, depth)
  }
  const messages = readMessages(value, depth)

  if (messages.length) {
    return messages
  }
  return Object.entries(value).flatMap(([field, fieldValue]) => {
    const fieldMessages = readMessages(fieldValue, depth + 1)

    return fieldMessages.length ? [`${field}: ${fieldMessages.join(', ')}`] : []
  })
}

const readDetailsMessage = (body: unknown): string | null => {
  if (!isRecord(body) || typeof body.code !== 'number' || !isRecord(body.data)) {
    return null
  }
  const details = body.data.details
  return isRecord(details) && typeof details.message === 'string' && details.message.trim()
    ? details.message
    : null
}

export const getServerMessage = (body: unknown): string => {
  const details = readDetailsMessage(body)
  if (details !== null) {
    return details.trim()
  }
  return isRecord(body) && typeof body.message === 'string' ? body.message.trim() : ''
}

export const getApiErrorMessage = (body: unknown): string => {
  const details = readDetailsMessage(body)
  return truncate(
    details !== null ? toPlainText(details) : [...new Set(readMessages(body, 0))].join('; '),
  )
}

const HTML_PATTERN = /<\/?[a-z][^>]*>/i
const SERVER_DUMP_PATTERN = /\b(fatal error|parse error|stack trace|uncaught \w+)\b/i

const isServerDump = (status: number, body: unknown): boolean =>
  status >= 500 &&
  typeof body === 'string' &&
  (HTML_PATTERN.test(body) || SERVER_DUMP_PATTERN.test(body))

const SERVICE_UNAVAILABLE_STATUSES = [502, 503, 504]

export const isServiceUnavailable = (status: number): boolean =>
  SERVICE_UNAVAILABLE_STATUSES.includes(status)

export const getApiErrorDetail = (error: ApiError): string =>
  isServiceUnavailable(error.status) || isServerDump(error.status, error.body)
    ? ''
    : getApiErrorMessage(error.body)

export const isUnsupportedAccount = (status: number, body: unknown): boolean =>
  status === 403 && getApiErrorMessage(body) === 'Forbidden: invalid user'

const TWO_FACTOR_SETUP_REQUIRED = 'two_factor_setup_required'

// The authentication middleware refuses with {code, message}; on a version 2 route the envelope
// middleware wraps it as {code: 403, message, data: {type}}.
export const isTwoFactorSetupRequired = (status: number, body: unknown): boolean =>
  status === 403 &&
  isRecord(body) &&
  (body.code === TWO_FACTOR_SETUP_REQUIRED ||
    (isRecord(body.data) && body.data.type === TWO_FACTOR_SETUP_REQUIRED))

export const isTwoFactorSetupError = (error: unknown): boolean =>
  isApiError(error) && isTwoFactorSetupRequired(error.status, error.body)

// A session key past its lifetime: {code: 'session_expired'} on version 1, data.type on version 2.
// The other refusals of a session (a key replaced or revoked) do not say why.
export const isSessionExpired = (status: number, body: unknown): boolean =>
  status === 401 &&
  isRecord(body) &&
  (body.code === 'session_expired' || (isRecord(body.data) && body.data.type === 'session_expired'))

export const isAuthenticationFailure = (status: number, body: unknown): boolean => {
  if (status === 401) {
    return true
  }
  return (
    status === 403 &&
    /^Forbidden: (no credentials|invalid user|wrong secret key)$/.test(getApiErrorMessage(body))
  )
}

export type FieldErrors = Record<string, string>

const readEnvelopeData = (body: unknown): Record<string, unknown> | null => {
  if (!isRecord(body) || typeof body.code !== 'number' || !isRecord(body.data)) {
    return null
  }
  return body.data
}

export const getApiErrorType = (error: unknown): string | null => {
  if (!isApiError(error)) {
    return null
  }
  const data = readEnvelopeData(error.body)
  return typeof data?.type === 'string' ? data.type : null
}

export const isValidationError = (error: unknown): boolean =>
  isApiError(error) && error.status === 400 && getApiErrorType(error) === 'validation_error'

export const getFieldErrors = (error: unknown): FieldErrors => {
  if (!isApiError(error)) {
    return {}
  }
  const errors = readEnvelopeData(error.body)?.errors
  if (!Array.isArray(errors)) {
    return {}
  }
  return Object.fromEntries(
    errors.flatMap((item) =>
      isRecord(item) && typeof item.key === 'string' && typeof item.message === 'string'
        ? [[item.key, item.message]]
        : [],
    ),
  )
}
