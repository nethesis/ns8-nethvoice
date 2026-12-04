//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { REST_V2, v2, v2Users, type MockApi, type MockResponse } from '../fixtures/mockApi'

export const REST = '/freepbx/rest'
export const TANCREDI = '/tancredi/api/v1'

export { REST_V2 }

export const PHONE_MAC = '00-15-65-AB-CD-01'
export const FREE_PHONE_MAC = '0C-38-3E-00-00-02'

const device = (id: number, type: string, extension: string, extra: object = {}) => ({
  id,
  user_id: null,
  mac: null,
  vendor: null,
  model: null,
  line: null,
  extension,
  secret: 'invented-sip-secret',
  web_user: null,
  web_password: null,
  type,
  srtp: null,
  registered: false,
  ...extra,
})

export const RAW_USERS = [
  {
    id: '11',
    username: 'a.miller',
    displayname: 'Anna Miller',
    default_extension: '300',
    email: '',
    password: null,
    profile: 2,
    devices: [
      device(1, 'webrtc', '300'),
      device(2, 'physical', '91300', {
        mac: '00:15:65:AB:CD:01',
        vendor: 'Yealink/Dreamwave',
        model: 'yealink-T46',
        line: 1,
      }),
    ],
  },
  {
    id: '12',
    username: 'c.davis',
    displayname: 'Christopher Davis',
    default_extension: '301',
    email: '',
    password: null,
    profile: 1,
    devices: [device(3, 'webrtc', '301'), device(4, 'nethlink', '91301')],
  },
  {
    id: '13',
    username: 'd.jones',
    displayname: 'Daniel Jones',
    default_extension: 'none',
    email: '',
    password: null,
    profile: null,
    devices: [],
  },
]

export const GROUPS = [
  { id: 1, name: 'Sales' },
  { id: 2, name: 'Support' },
  { id: 3, name: 'Backoffice' },
]

export const GROUP_MEMBERS: Record<string, number[]> = {
  '1': [11, 12],
  '2': [12],
  '3': [12],
}

const rawProfile = (id: number, name: string) => ({
  id,
  name,
  macro_permissions: {},
  outbound_routes_permissions: [],
})

export const PROFILES = [
  rawProfile(1, 'Base'),
  rawProfile(2, 'Standard'),
  rawProfile(3, 'Advanced'),
]

export const TANCREDI_PHONES = [
  { mac: PHONE_MAC, model: 'yealink-T46', display_name: 'Yealink' },
  { mac: FREE_PHONE_MAC, model: 'fanvil-X4U', display_name: 'Fanvil' },
]

export const TANCREDI_MODELS = [
  { name: 'yealink-T46', display_name: 'Yealink T46', model_url: '' },
  { name: 'fanvil-X4U', display_name: 'Fanvil X4U', model_url: '' },
]

export const ACCOUNTS = [
  {
    username: 'a.miller',
    display_name: 'Anna Miller',
    mail: 'anna.miller@example.org',
    locked: false,
    domain_admin: false,
  },
  {
    username: 'c.davis',
    display_name: 'Christopher Davis',
    mail: '',
    locked: false,
    domain_admin: false,
  },
  {
    username: 'd.jones',
    display_name: 'Daniel Jones',
    mail: '',
    locked: false,
    domain_admin: false,
  },
]

type UsersApiOptions = {
  users?: unknown
  usersStatus?: number
  orphans?: unknown
  domain?: unknown
  accounts?: unknown
}

export const usersResponse = (users: unknown, status = 200): MockResponse =>
  status === 200
    ? v2Users(users as Parameters<typeof v2Users>[0])
    : { status, json: { code: status, message: 'error', data: { type: 'internal_error' } } }

export const mockUsersApi = (mockApi: MockApi, options: UsersApiOptions = {}) => {
  let syncRunning = false

  return mockApi
    .on('GET', `${REST_V2}/users/sync/status`, () => {
      const running = syncRunning
      syncRunning = false
      return v2({ running })
    })
    .on('POST', `${REST_V2}/users/sync`, () => {
      syncRunning = true
      return v2({ started: true }, 202)
    })
    .on('GET', `${REST_V2}/user-domain`, v2(options.domain ?? { manageable: true, reason: null }))
    .on('GET', `${REST_V2}/user-domain/accounts`, v2({ accounts: options.accounts ?? ACCOUNTS }))
    .on('GET', `${REST_V2}/users`, usersResponse(options.users ?? RAW_USERS, options.usersStatus))
    .on('GET', `${REST}/users/:all`, {
      status: options.usersStatus ?? 200,
      json: options.users ?? RAW_USERS,
    })
    .on('GET', `${REST_V2}/groups`, v2({ groups: GROUPS }))
    .on('GET', `${REST_V2}/groups/:id/members`, (request) =>
      v2({ user_ids: GROUP_MEMBERS[request.path.split('/').at(-2) ?? ''] ?? [] }),
    )
    .on('GET', `${REST_V2}/profiles`, v2({ profiles: PROFILES }))
    .on(
      'GET',
      `${REST_V2}/voicemails`,
      v2({ voicemails: [{ extension: '300', name: 'Anna Miller', email: '' }] }),
    )
    .on(
      'GET',
      `${REST_V2}/users/mobiles`,
      v2({
        mobiles: [
          { username: 'a.miller', mobile: '3331234567' },
          { username: 'c.davis', mobile: null },
        ],
      }),
    )
    .on(
      'GET',
      `${REST_V2}/license/user-limits`,
      v2({ configured: 2, limit: null, configurable: null }),
    )
    .on('GET', `${REST_V2}/main-extensions/orphans`, v2({ orphans: options.orphans ?? [] }))
    .on('GET', `${TANCREDI}/models`, { json: TANCREDI_MODELS })
}

export const mockUserPhonesApi = (mockApi: MockApi) =>
  mockApi
    .on('GET', `${TANCREDI}/phones`, { json: TANCREDI_PHONES })
    .on('GET', `${TANCREDI}/models`, { json: TANCREDI_MODELS })
    .on('GET', `${TANCREDI}/defaults`, { json: { adminpw: 'invented-admin-pw' } })

export const mockWrites = (mockApi: MockApi) =>
  mockApi
    .on('PUT', `${REST_V2}/users/:username/main-extension`, (request) =>
      v2({ extension: (request.body as { extension: string }).extension }),
    )
    .on('DELETE', `${REST_V2}/users/:username/main-extension`, v2())
    .on('PUT', `${REST_V2}/users/:username/mobile`, (request) =>
      v2({ mobile: (request.body as { mobile: string }).mobile || null }),
    )
    .on('PUT', `${REST_V2}/main-extensions/:extension/voicemail`, v2())
    .on('DELETE', `${REST_V2}/main-extensions/:extension/voicemail`, v2())
    .on('PUT', `${REST_V2}/users/:username/profile`, (request) => v2(request.body))
    .on('PUT', `${REST_V2}/users/:username/groups`, (request) => v2(request.body))
    .on('PUT', `${REST_V2}/main-extensions/:extension/devices/:type`, v2({ extension: '9x' }))
    .on('DELETE', `${REST_V2}/main-extensions/:extension/devices/:type`, v2())
    .on('PATCH', `${REST_V2}/main-extensions/bulk-settings`, v2())

export const CSV_IMPORT_ID = '0123456789abcdef'

export const csvImportStatus = (
  state: 'running' | 'completed' | 'failed',
  progress: number,
  extra: { error?: string; problems?: unknown[] } = {},
): MockResponse => v2({ id: CSV_IMPORT_ID, state, progress, error: null, problems: [], ...extra })

export const csvImportMock = (mockApi: MockApi, finalStatus: MockResponse) => {
  let polls = 0

  return mockApi
    .on('POST', `${REST_V2}/users/imports`, v2({ id: CSV_IMPORT_ID }, 202))
    .on('GET', `${REST_V2}/users/imports/:id`, () => {
      polls += 1
      return polls === 1 ? csvImportStatus('running', 50) : finalStatus
    })
}

const MAIN_EXTENSION_PATH = /^\/freepbx\/rest\/v2\/users\/([^/]+)\/main-extension$/

export const mainExtensionCalls = (mockApi: MockApi) =>
  mockApi.calls.flatMap((call) => {
    const match = call.path.match(MAIN_EXTENSION_PATH)

    if (!match || !['PUT', 'DELETE'].includes(call.method)) {
      return []
    }
    return [
      {
        username: decodeURIComponent(match[1] ?? ''),
        extension: call.method === 'PUT' ? (call.body as { extension: string }).extension : '',
      },
    ]
  })

export const enabledDevices = (mockApi: MockApi, type: string) =>
  mockApi
    .callsTo('PUT', `${REST_V2}/main-extensions/:extension/devices/${type}`)
    .map((call) => ({ extension: call.path.split('/').at(-3) ?? '' }))
