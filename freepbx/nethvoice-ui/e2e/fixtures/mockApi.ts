//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { test as base, expect, type Page, type Route } from '@playwright/test'

export type MockRequest = {
  method: string
  path: string
  query: URLSearchParams
  body: unknown
  headers: Record<string, string>
}

export type MockResponse = {
  status?: number
  json?: unknown
  body?: string | Buffer
  contentType?: string
  headers?: Record<string, string>
}

export type MockHandler = (request: MockRequest) => MockResponse | Promise<MockResponse>

export type RecordedCall = { method: string; path: string; body: unknown }

const API_PREFIXES = ['/freepbx/rest', '/api', '/tancredi/api/v1']

export const REST_V2 = '/freepbx/rest/v2'

export const v2 = (data: unknown = null, status = 200, message = 'success'): MockResponse => ({
  status,
  json: { code: status, message, data },
})

export const v2Error = (
  status: number,
  type: string,
  errors: { key: string; message: string }[] = [],
  message = type.replace(/_/g, ' '),
): MockResponse => ({
  status,
  json: { code: status, message, data: errors.length ? { type, errors } : { type } },
})

export const v2Invalid = (
  errors: { key: string; message: string; value?: string }[],
  detail?: string,
): MockResponse => ({
  status: 400,
  json: {
    code: 400,
    message: 'validation failed',
    data: {
      type: 'validation_error',
      errors,
      ...(detail === undefined ? {} : { details: { message: detail } }),
    },
  },
})

type LegacyUser = {
  id: number | string
  username: string
  displayname?: string | null
  default_extension?: string | null
  email?: string | null
  profile?: number | null
  devices?: Record<string, unknown>[] | null
}

export const toV2User = (user: LegacyUser) => ({
  id: Number(user.id),
  username: user.username,
  display_name: user.displayname ?? '',
  main_extension:
    !user.default_extension || user.default_extension === 'none' ? null : user.default_extension,
  email: user.email ?? '',
  profile_id: user.profile ?? null,
  devices: (user.devices ?? []).map((device) => ({
    id: Number(device.id),
    type: String(device.type ?? ''),
    extension: (device.extension as string | null | undefined) ?? null,
    mac: (device.mac as string | null | undefined) ?? null,
    vendor: (device.vendor as string | null | undefined) ?? null,
    model: (device.model as string | null | undefined) ?? null,
    line: device.line === undefined || device.line === null ? null : Number(device.line),
    srtp: device.srtp === undefined || device.srtp === null ? null : Boolean(device.srtp),
    registered: device.registered === true,
  })),
})

export const v2Users = (users: LegacyUser[]): MockResponse => v2({ users: users.map(toV2User) })

export const v2GroupMembers = (members: Record<string, number[]>): MockResponse =>
  v2({
    members: Object.entries(members)
      .filter(([, userIds]) => userIds.length > 0)
      .map(([groupId, userIds]) => ({ group_id: Number(groupId), user_ids: userIds })),
  })

export const E2E_CREDENTIALS = { user: 'admin', hash: 'e2e-secret-key' }

export const SIGN_IN_PATH = '/freepbx/rest/signin'

export const E2E_SIGN_IN_KEY = '0123456789abcdef0123456789abcdef01234567'

const routeKey = (method: string, path: string) => `${method.toUpperCase()} ${path}`

const toPattern = (path: string) =>
  new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:[A-Za-z_]+/g, '[^/]+')}$`)

const AMBIENT_CALLS = new Set([
  routeKey('POST', `${REST_V2}/admin-phone/sessions`),
  routeKey('POST', `${REST_V2}/freepbx-sessions`),
])

export class MockApi {
  readonly allCalls: RecordedCall[] = []
  private unmockedAllowed = false
  private gateHandler: ((request: MockRequest) => MockResponse | null) | null = null
  private readonly handlers = new Map<string, { pattern: RegExp; handler: MockHandler }>()

  on(method: string, path: string, handler: MockHandler | MockResponse) {
    this.handlers.set(routeKey(method, path), {
      pattern: toPattern(path),
      handler: typeof handler === 'function' ? handler : () => handler,
    })
    return this
  }

  // Answers before the handlers, like the authentication middleware of the server: a gate that
  // returns null lets the request reach its handler.
  gate(handler: (request: MockRequest) => MockResponse | null) {
    this.gateHandler = handler
    return this
  }

  allowUnmockedCalls() {
    this.unmockedAllowed = true
    return this
  }

  get calls(): RecordedCall[] {
    return this.allCalls.filter((call) => !AMBIENT_CALLS.has(routeKey(call.method, call.path)))
  }

  callsTo(method: string, path: string): RecordedCall[] {
    const pattern = toPattern(path)
    return this.allCalls.filter(
      (call) => call.method === method.toUpperCase() && pattern.test(call.path),
    )
  }

  async install(page: Page) {
    await page.route(
      (url) => API_PREFIXES.some((prefix) => url.pathname.startsWith(`${prefix}/`)),
      (route) => this.fulfill(route),
    )
  }

  private async fulfill(route: Route) {
    const request = route.request()
    const url = new URL(request.url())
    const method = request.method().toUpperCase()
    let body: unknown = null

    try {
      body = request.postDataJSON()
    } catch {
      body = request.postData()
    }

    this.allCalls.push({ method, path: url.pathname, body })

    const mockRequest: MockRequest = {
      method,
      path: url.pathname,
      query: url.searchParams,
      body,
      headers: request.headers(),
    }
    const gated = this.gateHandler?.(mockRequest) ?? null

    if (gated) {
      await this.respond(route, gated)
      return
    }

    const match = [...this.handlers.entries()].find(
      ([key, entry]) => key.startsWith(`${method} `) && entry.pattern.test(url.pathname),
    )

    if (!match) {
      await route.fulfill({
        status: 599,
        contentType: 'application/json',
        body: JSON.stringify({ error: `e2e: no mock for ${method} ${url.pathname}` }),
      })
      return
    }

    await this.respond(route, await match[1].handler(mockRequest))
  }

  private async respond(route: Route, response: MockResponse) {
    await route.fulfill({
      status: response.status ?? 200,
      contentType: response.contentType ?? 'application/json',
      headers: response.headers,
      body: response.body ?? (response.json === undefined ? '' : JSON.stringify(response.json)),
    })
  }

  unmockedCalls(): RecordedCall[] {
    if (this.unmockedAllowed) {
      return []
    }
    return this.calls.filter(
      (call) =>
        ![...this.handlers.entries()].some(
          ([key, entry]) => key.startsWith(`${call.method} `) && entry.pattern.test(call.path),
        ),
    )
  }
}

export const SETUP_PATH = `${REST_V2}/setup`

export const SETUP_COMPLETE_PATH = `${REST_V2}/setup/complete`

export const SETUP_COUNTRY_PATH = `${REST_V2}/setup/country`

export const mockWizardState = (
  mockApi: MockApi,
  step: number | null,
  inProgress = true,
  country: string | null = null,
) => {
  let setup = { step, in_progress: step === null ? true : inProgress }
  let savedCountry = country

  return mockApi
    .on('GET', SETUP_PATH, () => v2({ setup: { ...setup, country: savedCountry } }))
    .on('PUT', SETUP_PATH, (request) => {
      setup = { step: (request.body as { step: number | null }).step, in_progress: true }
      return v2({ setup })
    })
    .on('PUT', SETUP_COUNTRY_PATH, (request) => {
      savedCountry = (request.body as { country: string }).country
      return v2({ country: savedCountry })
    })
    .on('POST', SETUP_COMPLETE_PATH, () => {
      setup = { step: 13, in_progress: false }
      return v2({ setup })
    })
}

export const mockPermissions = (
  mockApi: MockApi,
  permissions: string[],
  username = E2E_CREDENTIALS.user,
  readOnly: string[] = [],
  twoFactor: { required?: boolean; setupRequired?: boolean } = {},
  freepbxAccess = permissions.includes('superadmin'),
) =>
  mockApi.on(
    'GET',
    `${REST_V2}/me`,
    v2({
      me: {
        username,
        permissions,
        read_only: readOnly,
        administrator: permissions.includes('superadmin'),
        two_factor_required: twoFactor.required ?? permissions.includes('superadmin'),
        two_factor_setup_required: twoFactor.setupRequired ?? false,
        freepbx_access: freepbxAccess,
      },
    }),
  )

export const mockSignIn = (
  mockApi: MockApi,
  permissions: string[] = ['superadmin'],
  user?: string,
  twoFactorSetupRequired = false,
  freepbxAccess = permissions.includes('superadmin'),
) =>
  mockApi.on('POST', SIGN_IN_PATH, (request) => ({
    json: {
      user: user ?? (request.body as { username: string }).username,
      secretkey: E2E_SIGN_IN_KEY,
      permissions,
      read_only: [],
      administrator: permissions.includes('superadmin'),
      two_factor_required: permissions.includes('superadmin'),
      two_factor_setup_required: twoFactorSetupRequired,
      freepbx_access: freepbxAccess,
      source: 'domain',
    },
  }))

type Fixtures = {
  mockApi: MockApi
  signedIn: void
}

export const test = base.extend<Fixtures>({
  mockApi: async ({ page }, use) => {
    const mockApi = new MockApi()

    mockApi
      .on('POST', `${REST_V2}/freepbx-sessions`, v2(null, 201))
      .on('DELETE', `${REST_V2}/sessions/current`, v2())
      .on('GET', `${REST_V2}/admin-phone`, v2({ admin_phone: { enabled: false, extension: null } }))
      .on(
        'POST',
        `${REST_V2}/admin-phone/sessions`,
        v2(
          {
            session: {
              extension: '770000',
              secret: 'e2e-sip-secret',
              display_name: 'Admin (test)',
              sip_host: '127.0.0.1',
              sip_port: 5060,
              cti_host: 'cti.example.org',
              reloading: false,
              trunk_calls: true,
            },
          },
          201,
        ),
      )
      .on('GET', '/freepbx/rest/mainextensions/userlimits', {
        json: { configured: 0, limit: false, configurable: false },
      })
      .on(
        'GET',
        `${REST_V2}/license/user-limits`,
        v2({ configured: 0, limit: null, configurable: null }),
      )
      .on('GET', '/freepbx/rest/dashboard/calls', (request) => {
        const today = { total: 0, answered: 0, missed: 0, invalid: 0, calls_by_hour: [] }
        const range = request.query.get('range')

        return {
          json: range
            ? { ...today, range, source: 'local', history_start: null, series: [] }
            : today,
        }
      })
      .on('GET', '/freepbx/rest/dashboard/system', {
        json: { release: null, uptime_seconds: 0, load_average: 0, memory_used_percent: 0 },
      })
      .on('GET', '/freepbx/rest/dashboard/phones', {
        json: { provisioned: 0, pending: 0, unassigned: 0, failed: 0, unknown: 0, total: 0 },
      })
      .on('GET', `${REST_V2}/dashboard/calls`, (request) => {
        const today = { total: 0, answered: 0, missed: 0, invalid: 0, calls_by_hour: [] }
        const range = request.query.get('range')

        return v2({
          calls: range
            ? {
                ...today,
                range,
                history_start: null,
                queue_count: 0,
                series_start: null,
                queues: [],
              }
            : today,
        })
      })
      .on(
        'GET',
        `${REST_V2}/dashboard/system`,
        v2({
          system: { release: null, uptime_seconds: 0, load_average: 0, memory_used_percent: 0 },
        }),
      )
      .on(
        'GET',
        `${REST_V2}/dashboard/phones`,
        v2({
          phones: { provisioned: 0, pending: 0, unassigned: 0, failed: 0, unknown: 0, total: 0 },
        }),
      )
      .on('GET', `${REST_V2}/dashboard/overview`, v2Error(404, 'not_found'))
      .on('GET', `${REST_V2}/live/trunks`, v2({ trunks: {} }))
      .on('GET', `${REST_V2}/me/avatar`, v2({ avatar: null }))
      .on('GET', `${REST_V2}/agents/access`, v2Error(404, 'not_found'))
    mockWizardState(mockApi, 13, false)
    mockPermissions(mockApi, ['superadmin'])
    mockSignIn(mockApi)

    await mockApi.install(page)
    await use(mockApi)

    expect(mockApi.unmockedCalls(), 'every API call of a spec must be mocked').toEqual([])
  },

  signedIn: async ({ page }, use) => {
    await page.addInitScript((credentials) => {
      localStorage.setItem('secretkey', JSON.stringify(credentials))
    }, E2E_CREDENTIALS)
    await use()
  },
})

export { expect }
