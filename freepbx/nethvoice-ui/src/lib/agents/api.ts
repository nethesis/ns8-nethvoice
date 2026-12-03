//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { api } from '@/lib/api/client'
import { isApiError, isAuthenticationFailure } from '@/lib/api/errors'
import { readStoredCredentials } from '@/stores/login'

export const AGENTS_KEY = 'agents'

export const AGENTS_DRAFT_RECOVERY_KEY = 'nethvoice.agents.edit'

export const AGENTS_REQUEST_TIMEOUT = 45_000

export type AgentsMethod = 'GET' | 'POST' | 'PUT' | 'DELETE'

type JsonObject = Record<string, unknown>

type RequestInit = {
  params?: { query?: Record<string, unknown> }
  body?: unknown
  headers?: Record<string, string>
  signal?: AbortSignal
}

type UntypedClient = {
  request: (method: string, path: string, init: RequestInit) => Promise<{ data?: unknown }>
}

const client = api as unknown as UntypedClient

type AccessEnvelope = { user: string; csrf: string }

let accessPromise: Promise<AccessEnvelope> | undefined

const currentUser = () => readStoredCredentials()?.user ?? ''

const requestSignal = (signal?: AbortSignal) => {
  const timeout = AbortSignal.timeout(AGENTS_REQUEST_TIMEOUT)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

const queryParams = (params?: JsonObject) =>
  params
    ? Object.fromEntries(
        Object.entries(params).filter(([, value]) => value !== undefined && value !== null),
      )
    : undefined

export class AgentsAccessUnavailable extends Error {
  constructor() {
    super('agents_unavailable')
    this.name = 'AgentsAccessUnavailable'
  }
}

const fetchAccess = async (user: string, signal?: AbortSignal): Promise<AccessEnvelope> => {
  try {
    const { data } = await client.request('get', '/agents/access', {
      signal: requestSignal(signal),
    })
    const csrf = (data as { csrf?: unknown } | undefined)?.csrf

    if (typeof csrf !== 'string' || !csrf) {
      throw new Error('invalid_access')
    }
    return { user, csrf }
  } catch (error) {
    if (isApiError(error) && error.status === 404) {
      throw new AgentsAccessUnavailable()
    }
    throw error
  }
}

export const access = (signal?: AbortSignal): Promise<AccessEnvelope> => {
  const user = currentUser()

  if (!user) {
    return Promise.reject(new Error('authentication_required'))
  }

  if (!accessPromise) {
    const pending = fetchAccess(user, signal)

    accessPromise = pending
    pending
      .then((envelope) => {
        if (envelope.user !== currentUser() && accessPromise === pending) {
          accessPromise = undefined
        }
      })
      .catch(() => {
        if (accessPromise === pending) {
          accessPromise = undefined
        }
      })
    return pending
  }
  return accessPromise.then((envelope) => {
    if (envelope.user === user) {
      return envelope
    }
    accessPromise = undefined
    return access(signal)
  })
}

export const forgetAccess = () => {
  accessPromise = undefined
}

export const getAgentsAvailability = async (signal?: AbortSignal): Promise<boolean> => {
  forgetAccess()

  try {
    await access(signal)
    return true
  } catch (error) {
    if (error instanceof AgentsAccessUnavailable) {
      return false
    }
    throw error
  }
}

const send = async <T>(
  method: AgentsMethod,
  path: string,
  data: unknown,
  params: JsonObject | undefined,
  signal: AbortSignal | undefined,
  csrf: string | undefined,
): Promise<T> => {
  const response = await client.request(method.toLowerCase(), `/agents${path}`, {
    params: { query: queryParams(params) },
    ...(method === 'GET' ? {} : { body: data ?? {}, headers: { 'X-Agents-CSRF': csrf ?? '' } }),
    signal: requestSignal(signal),
  })
  return response.data as T
}

export async function request<T = JsonObject>(
  method: AgentsMethod,
  path: string,
  data?: unknown,
  params?: JsonObject,
  signal?: AbortSignal,
): Promise<T> {
  if (method === 'GET') {
    return send<T>(method, path, data, params, signal, undefined)
  }
  const { csrf } = await access()

  try {
    return await send<T>(method, path, data, params, signal, csrf)
  } catch (error) {
    if (errorCode(error) !== 'csrf_invalid') {
      throw error
    }
    forgetAccess()
    const renewed = await access()
    return send<T>(method, path, data, params, signal, renewed.csrf)
  }
}

const CODE_PATTERN = /^[a-z_]{1,64}$/

const LOCAL_CODES = ['authentication_required', 'invalid_json', 'revision_conflict']

const isUncertain = (error: unknown) =>
  error instanceof TypeError ||
  (error instanceof DOMException && ['AbortError', 'TimeoutError'].includes(error.name))

export function errorCode(error: unknown): string {
  if (isApiError(error)) {
    if (isAuthenticationFailure(error.status, error.body)) {
      return 'authentication_required'
    }
    const code = (error.body as { error?: unknown } | null)?.error
    return typeof code === 'string' && CODE_PATTERN.test(code) ? code : 'request_failed'
  }
  if (isUncertain(error)) {
    return 'request_uncertain'
  }
  return error instanceof Error && LOCAL_CODES.includes(error.message)
    ? error.message
    : 'request_failed'
}

export function errorDetails(error: unknown): JsonObject {
  const body = isApiError(error) ? error.body : null
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as JsonObject) : {}
}

export function loadErrorCode(
  error: unknown,
  known: (code: string) => boolean = () => false,
): string {
  const code = errorCode(error)

  if (code === 'request_uncertain') {
    return 'load_timeout'
  }

  if (code === 'invalid_identifier') {
    return 'not_found'
  }

  if (!isApiError(error) || (code !== 'request_failed' && known(code))) {
    return code
  }

  if (error.status === 404) {
    return 'not_found'
  }
  return error.status >= 500 ? 'request_unavailable' : code
}
