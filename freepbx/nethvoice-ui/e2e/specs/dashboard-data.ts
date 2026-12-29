//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import {
  REST_V2,
  v2,
  v2Error,
  type MockHandler,
  type MockRequest,
  type MockResponse,
} from '../fixtures/mockApi'

export const LIVE_EXTENSIONS = `${REST_V2}/live/extensions`

export const LIVE_TRUNKS = `${REST_V2}/live/trunks`

export const LIVE_USERS = `${REST_V2}/live/users`

export const DASHBOARD_COUNTERS = `${REST_V2}/dashboard/counters`

export const DASHBOARD_CALLS = `${REST_V2}/dashboard/calls`

export const DASHBOARD_SYSTEM = `${REST_V2}/dashboard/system`

export const DASHBOARD_PHONES = `${REST_V2}/dashboard/phones`

export const USER_LIMITS = `${REST_V2}/license/user-limits`

export const GROUPS = `${REST_V2}/groups`

const ERROR_TYPES: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  500: 'internal_error',
  502: 'bad_gateway',
  503: 'service_unavailable',
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const errorMessage = (json: unknown, status: number): string => {
  if (isRecord(json)) {
    for (const key of ['message', 'error']) {
      if (typeof json[key] === 'string' && json[key] !== '') {
        return json[key]
      }
    }
  }
  return typeof json === 'string' && json !== '' ? json : (ERROR_TYPES[status] ?? 'error')
}

export const asV2 =
  (key: string, response: MockResponse | MockHandler): MockHandler =>
  async (request: MockRequest) => {
    const answer = typeof response === 'function' ? await response(request) : response
    const status = answer.status ?? 200

    if (status >= 400) {
      return v2Error(status, ERROR_TYPES[status] ?? 'error', [], errorMessage(answer.json, status))
    }
    return v2({ [key]: answer.json }, status)
  }

export const v2Counters = (counters: {
  users: number
  trunks: number
  inboundRoutes: number
  outboundRoutes: number
}): MockResponse =>
  v2({
    counters: {
      users: counters.users,
      trunks: counters.trunks,
      inbound_routes: counters.inboundRoutes,
      outbound_routes: counters.outboundRoutes,
    },
  })

export const v2UserLimits = (configured: number, limit: number | null): MockResponse =>
  v2({ configured, limit, configurable: limit === null ? null : Math.max(0, limit - configured) })

export const v2Groups = (groups: { id: number; name: string }[]): MockResponse => v2({ groups })
