//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import { expect, REST_V2, test, v2, v2Users, type MockApi } from '../fixtures/mockApi'
import { mockActivity } from './agents-activity-data'
import { mockAgents, OPENAI_TRUNK, profile } from './agents-data'
import {
  asV2,
  DASHBOARD_COUNTERS,
  LIVE_EXTENSIONS,
  LIVE_TRUNKS,
  LIVE_USERS,
  v2Counters,
} from './dashboard-data'
import { mockGroupsApi, PBX_USERS } from './groups-data'
import { mockPhonesApi, mockStoredDefaults, TANCREDI } from './phones-data'
import { PROFILES } from './profiles-data'
import { v2InboundRoutes, v2OutboundRouteTemplates } from './routes-data'
import {
  FXS_GATEWAY,
  ISDN_GATEWAY,
  mockTrunksApi,
  v2OutboundRoutes,
  v2Providers,
  v2Trunks,
  VOIP_TRUNK,
} from './trunks-data'
import { ACCOUNTS, mockUserPhonesApi, mockUsersApi, RAW_USERS } from './users-data'
import { DOOR_PHONES, seedDemo, VideoBackend } from './video-sources-data'

const WIDTHS = [1024, 1280, 1366, 1440]

const LONG_NAME = 'Maria Alessandra Giovanna Bartholomew-Montgomery'
const LONG_USERNAME = 'headquarters.reception.desk.operator'
const LONG_MODEL = 'yealink-T58W-Pro-with-camera-and-expansion-module-for-reception'
const LONG_TRUNK = 'Secondary_provider_trunk_backup'
const LONG_GROUP = 'Customer care and technical support second level'
const LONG_DESCRIPTION = 'Headquarters customer care main number for the north east branch'
const LONG_HOST = 'database-replica-01.headquarters.branch-office.example.org'

const longUsers = Array.from({ length: 6 }, (_, index) => ({
  ...RAW_USERS[0],
  id: String(100 + index),
  username: `${LONG_USERNAME}.${index}`,
  displayname: `${LONG_NAME} ${index}`,
  default_extension: String(400 + index),
  email: `${LONG_USERNAME}.${index}@branch-office.example.org`,
}))

const longAccounts = longUsers.map((user, index) => ({
  username: user.username,
  display_name: user.displayname,
  mail: user.email,
  locked: index === 1,
  domain_admin: index === 2,
  admin_access: index === 3 ? 'full_access' : null,
}))

const longGroups = [
  { id: 1, name: LONG_GROUP },
  { id: 2, name: `${LONG_GROUP} backup` },
  { id: 3, name: 'Sales' },
]

const longGroupMembers = { '1': [2, 3, 4], '2': [2], '3': [3, 4] }

const longProfiles = PROFILES.map((item, index) => ({ ...item, name: `${LONG_GROUP} ${index}` }))

const inboundRoutes = {
  destinations: {
    'ext-queues,400,1': {
      destination: 'ext-queues,400,1',
      description: `400 ${LONG_GROUP}`,
      module: 'queues',
      name: 'Queues',
      edit_url: '',
    },
  },
  routes: Array.from({ length: 4 }, (_, index) => ({
    extension: `02123456${String(index).padStart(2, '0')}`,
    cidnum: index % 2 ? `06123456${String(index).padStart(2, '0')}` : '',
    description: `${LONG_DESCRIPTION} ${index}`,
    destination: 'ext-queues,400,1',
  })),
}

const longTrunks = Array.from({ length: 4 }, (_, index) => ({
  trunkid: 10 + index,
  name: `${LONG_TRUNK}_${index}`,
}))

const accountMocks = (mockApi: MockApi) =>
  mockApi
    .on('GET', `${REST_V2}/me/two-factor`, v2({ two_factor: { enabled: false } }))
    .on('GET', `${REST_V2}/me/password`, v2({ password: { manageable: true, reason: null } }))

type Section = {
  name: string
  path: string
  setup: (mockApi: MockApi) => unknown
  ready: (page: Page) => Promise<void>
}

const visibleText = (text: string) => (page: Page) =>
  expect(page.getByText(text).first()).toBeVisible()

const SECTIONS: Section[] = [
  {
    name: 'dashboard',
    path: './dashboard',
    setup: (mockApi) =>
      mockApi
        .on(
          'GET',
          DASHBOARD_COUNTERS,
          v2Counters({ users: 9, trunks: 4, inboundRoutes: 4, outboundRoutes: 4 }),
        )
        .on('GET', `${REST_V2}/groups`, v2({ groups: longGroups }))
        .on(
          'GET',
          `${REST_V2}/trunks`,
          v2Trunks(longTrunks.map((trunk) => ({ ...trunk, tech: 'pjsip', disabled: 'off' }))),
        )
        .on('GET', `${REST_V2}/inbound-routes`, v2InboundRoutes(inboundRoutes))
        .on('GET', LIVE_EXTENSIONS, asV2('extensions', { json: {} }))
        .on(
          'GET',
          LIVE_TRUNKS,
          asV2('trunks', {
            json: Object.fromEntries(
              longTrunks.map((trunk) => [
                trunk.name,
                { name: trunk.name, status: 'online', registration: 'registered' },
              ]),
            ),
          }),
        )
        .on('GET', LIVE_USERS, asV2('users', { json: {} })),
    ready: visibleText(`${LONG_TRUNK}_0`),
  },
  {
    name: 'users overview',
    path: './users/overview',
    setup: (mockApi) =>
      mockGroupsApi(mockApi, longGroups, longGroupMembers)
        .on('GET', `${REST_V2}/users`, v2Users(longUsers))
        .on('GET', LIVE_EXTENSIONS, asV2('extensions', { json: {} }))
        .on(
          'GET',
          LIVE_USERS,
          asV2('users', {
            json: Object.fromEntries(
              longUsers.map((user) => [
                user.username,
                {
                  name: user.displayname,
                  username: user.username,
                  main_presence: 'online',
                  endpoints: {
                    mainextension: [{ id: user.default_extension }],
                    extension: [{ id: user.default_extension, type: 'webrtc' }],
                  },
                },
              ]),
            ),
          }),
        )
        .on('GET', `${TANCREDI}/models`, { json: [] }),
    ready: visibleText(`${LONG_NAME} 0`),
  },
  {
    name: 'users',
    path: './users/users',
    setup: (mockApi) => {
      mockUserPhonesApi(mockApi)
      mockUsersApi(mockApi, {
        users: [...RAW_USERS, ...longUsers],
        accounts: [...ACCOUNTS, ...longAccounts],
      })
    },
    ready: visibleText(`${LONG_NAME} 0`),
  },
  {
    name: 'groups',
    path: './users/groups',
    setup: (mockApi) => mockGroupsApi(mockApi, longGroups, longGroupMembers),
    ready: visibleText(LONG_GROUP),
  },
  {
    name: 'profiles',
    path: './users/profiles',
    setup: (mockApi) =>
      mockApi
        .on('GET', `${REST_V2}/users`, v2Users(PBX_USERS))
        .on('GET', `${REST_V2}/profiles`, v2({ profiles: longProfiles }))
        .on(
          'GET',
          `${REST_V2}/license/user-limits`,
          v2({ configured: 3, limit: null, configurable: null }),
        ),
    ready: visibleText(`${LONG_GROUP} 0`),
  },
  {
    name: 'VoIP lines',
    path: './trunks/voip',
    setup: (mockApi) =>
      mockTrunksApi(mockApi, {
        liveState: {},
        trunks: Array.from({ length: 6 }, (_, index) => ({
          ...VOIP_TRUNK,
          trunkid: 100 + index,
          channelid: `${LONG_TRUNK}_${index}`,
          name: `${LONG_TRUNK}_${index}`,
          outcid: `02987654${String(index).padStart(2, '0')}`,
          details: {
            ...VOIP_TRUNK.details,
            sip_server: `sip-${index}.secondary-provider-with-long-name.example.org`,
            codecs: 'alaw,ulaw,g729,g722,opus',
          },
        })),
      }),
    ready: visibleText(`${LONG_TRUNK}_0`),
  },
  {
    name: 'physical lines',
    path: './trunks/physical',
    setup: (mockApi) =>
      mockTrunksApi(mockApi, {
        gateways: [
          { ...ISDN_GATEWAY, name: `${LONG_TRUNK} gateway` },
          { ...FXS_GATEWAY, name: `${LONG_GROUP} gateway` },
        ],
      }),
    ready: (page) => expect(page.getByRole('main').getByRole('button').first()).toBeVisible(),
  },
  {
    name: 'inbound routes',
    path: './routes/inbound',
    setup: (mockApi) =>
      mockApi.on('GET', `${REST_V2}/inbound-routes`, v2InboundRoutes(inboundRoutes)),
    ready: visibleText(`${LONG_DESCRIPTION} 0`),
  },
  {
    name: 'outbound routes',
    path: './routes/outbound',
    setup: (mockApi) =>
      mockApi
        .on(
          'GET',
          `${REST_V2}/outbound-routes`,
          v2OutboundRoutes(
            ['national', 'cellphone', 'international', 'toll'].map((kind, index) => ({
              route_id: index + 1,
              name: `${kind}_headquarters_branch_office`,
              seq: index,
              outcid: '',
              trunks: longTrunks,
            })),
          ),
        )
        .on('GET', `${REST_V2}/outbound-routes/templates`, v2OutboundRouteTemplates({ en: [] }))
        .on(
          'GET',
          `${REST_V2}/trunks`,
          v2Trunks(longTrunks.map((trunk) => ({ ...trunk, tech: 'pjsip' }))),
        )
        .on('GET', `${REST_V2}/providers`, v2Providers([])),
    ready: visibleText('national_headquarters_branch_office'),
  },
  {
    name: 'physical phones',
    path: './phones/phones',
    setup: (mockApi) => {
      const macs = Array.from(
        { length: 6 },
        (_, index) => `00-15-65-AB-CE-${String(index).padStart(2, '0')}`,
      )
      mockPhonesApi(mockApi, {
        phones: macs.map((mac) => ({
          mac,
          model: LONG_MODEL,
          display_name: 'Yealink',
          model_url: `${TANCREDI}/models/${LONG_MODEL}`,
          phone_url: `${TANCREDI}/phones/${mac}`,
        })),
      }).on(
        'GET',
        `${REST_V2}/users`,
        v2Users(
          macs.map((mac, index) => ({
            id: String(index + 10),
            username: `${LONG_USERNAME}.${index}`,
            displayname: `${LONG_NAME} ${index}`,
            default_extension: String(400 + index),
            email: '',
            profile: 3,
            devices: [
              {
                id: index + 100,
                type: 'physical',
                extension: String(91400 + index),
                mac: mac.replaceAll('-', ':'),
                vendor: 'Yealink',
                model: LONG_MODEL,
                line: 1,
                srtp: 0,
              },
            ],
          })) as Parameters<typeof v2Users>[0],
        ),
      )
    },
    ready: visibleText(`${LONG_NAME} 0`),
  },
  {
    name: 'phone models',
    path: './phones/models',
    setup: (mockApi) => mockPhonesApi(mockApi),
    ready: visibleText('Yealink T46'),
  },
  {
    name: 'phone settings',
    path: './phones/settings',
    setup: (mockApi) => mockStoredDefaults(mockPhonesApi(mockApi)),
    ready: (page) => expect(page.getByRole('main').getByRole('combobox').first()).toBeVisible(),
  },
  {
    name: 'phonebook',
    path: './integrations/phonebook',
    setup: (mockApi) =>
      mockApi
        .on(
          'GET',
          `${REST_V2}/phonebook-sources`,
          v2({
            phonebook_sources: Array.from({ length: 3 }, (_, index) => ({
              id: `custom_${index}`,
              db_type: 'mysql',
              host: LONG_HOST,
              port: '3306',
              username: 'reader',
              has_password: true,
              db_name: 'crm',
              query: 'SELECT * FROM contacts',
              mapping: { contact_name: 'name' },
              interval: '1440',
              name: `${LONG_DESCRIPTION} ${index}`,
              access: `group:${LONG_GROUP}`,
              enabled: true,
            })),
          }),
        )
        .on('GET', `${REST_V2}/phonebook-fields`, v2({ fields: ['name', 'company'] }))
        .on('GET', `${REST_V2}/phonebook-sources/sync/status`, v2({ statuses: [] }))
        .on(
          'GET',
          `${REST_V2}/phonebook-imports`,
          v2({
            imports: [
              {
                id: 1,
                created_at: '2026-11-18T15:40:00Z',
                owner: `${LONG_USERNAME}.0`,
                filename: `${LONG_DESCRIPTION}.csv`,
                type: `group:${LONG_GROUP}`,
                total: 132,
                imported: 132,
                skipped: 0,
                failed: 0,
              },
            ],
          }),
        )
        .on('GET', `${REST_V2}/groups`, v2({ groups: longGroups }))
        .on('GET', `${REST_V2}/users`, v2({ users: [] })),
    ready: visibleText(`${LONG_DESCRIPTION} 0`),
  },
  {
    name: 'video sources',
    path: './integrations/video-sources',
    setup: (mockApi) => {
      const backend = new VideoBackend()
      backend.doorPhones = DOOR_PHONES.map((phone) => ({ ...phone }))
      seedDemo(backend).install(mockApi)
    },
    ready: (page) => expect(page.getByRole('row').nth(1)).toBeVisible(),
  },
  {
    name: 'parameterized URLs',
    path: './integrations/parameterized-urls',
    setup: (mockApi) =>
      mockApi.on('GET', `${REST_V2}/profiles`, v2({ profiles: longProfiles })).on(
        'GET',
        `${REST_V2}/parameterized-urls`,
        v2({
          parameterized_urls: PROFILES.map((item, index) => ({
            id: index + 1,
            profile_id: item.id,
            url: `https://crm.headquarters.example.com/contacts/search?phone=$CALLER_NUMBER&name=$CALLER_NAME&call=$UNIQUEID&n=${index}`,
            only_queues: index % 2 === 0,
            name: `${LONG_DESCRIPTION} ${index}`,
          })),
        }),
      ),
    ready: visibleText(`${LONG_DESCRIPTION} 0`),
  },
  {
    name: 'customer cards',
    path: './integrations/customer-cards',
    setup: (mockApi) =>
      mockApi
        .on('GET', `${REST_V2}/profiles`, v2({ profiles: longProfiles }))
        .on(
          'GET',
          `${REST_V2}/db-connections`,
          v2({
            db_connections: [
              {
                id: 5,
                host: LONG_HOST,
                port: '5432',
                type: 'postgres',
                username: 'reader',
                has_password: true,
                builtin: false,
                pbx_server: false,
                name: `${LONG_DESCRIPTION} database`,
              },
            ],
          }),
        )
        .on(
          'GET',
          `${REST_V2}/db-connections/types`,
          v2({ types: [{ id: 'postgres', label: 'PostgreSQL' }] }),
        )
        .on(
          'GET',
          `${REST_V2}/customer-card-templates`,
          v2({
            templates: [
              {
                id: 'invoices_custom',
                name: `${LONG_DESCRIPTION} template`,
                custom: true,
                html: Buffer.from('<p>invoices</p>').toString('base64'),
                color: 'red',
              },
            ],
          }),
        )
        .on(
          'GET',
          `${REST_V2}/customer-cards`,
          v2({
            customer_cards: [
              {
                id: 4,
                name: `${LONG_DESCRIPTION} card`,
                query: Buffer.from('SELECT * FROM invoices').toString('base64'),
                template: 'invoices_custom',
                dbconn_id: 5,
                profiles: PROFILES.map((item) => item.id),
              },
            ],
          }),
        )
        .on('POST', `${REST_V2}/db-connections/test`, v2({ connected: true })),
    ready: visibleText(`${LONG_DESCRIPTION} card`),
  },
  {
    name: 'voice agents',
    path: './agents/agents',
    setup: (mockApi) =>
      mockAgents(mockApi, {
        profiles: Object.fromEntries(
          Array.from({ length: 4 }, (_, index) => [
            `agent_${index}`,
            profile({
              agent_id: `agent_${index}`,
              name: `${LONG_DESCRIPTION} ${index}`,
              kind: 'custom',
              enabled: index % 2 === 0,
            }),
          ]),
        ),
      }),
    ready: visibleText(`${LONG_DESCRIPTION} 0`),
  },
  {
    name: 'voice agent lines',
    path: './agents/trunks',
    setup: (mockApi) =>
      mockAgents(mockApi, {
        trunks: Array.from({ length: 3 }, (_, index) => ({
          ...OPENAI_TRUNK,
          binding_id: `trunk_${index}`,
          name: `${LONG_TRUNK}_${index}`,
        })),
      }),
    ready: visibleText(`${LONG_TRUNK}_0`),
  },
  {
    name: 'voice agent activity',
    path: './agents/activity',
    setup: (mockApi) => mockActivity(mockApi),
    ready: (page) => expect(page.getByTestId('monitoring-total')).toBeVisible(),
  },
  {
    name: 'account',
    path: './account',
    setup: accountMocks,
    ready: (page) => expect(page.getByRole('main').getByRole('heading').first()).toBeVisible(),
  },
  {
    name: 'API keys',
    path: './account/api-keys',
    setup: (mockApi) =>
      accountMocks(mockApi).on(
        'GET',
        `${REST_V2}/me/api-keys`,
        v2({
          api_keys: Array.from({ length: 3 }, (_, index) => ({
            id: `00000000-0000-4000-8000-00000000000${index}`,
            name: `${LONG_DESCRIPTION} ${index}`,
            key_public: `headquarters${'0'.repeat(18)}`,
            mode: index % 2 ? 'write' : 'read',
            expires_at: '2099-01-01T00:00:00Z',
            last_used_at: '2026-11-30T10:00:00Z',
            last_used_ip: '2001:db8:85a3::8a2e:370:7334',
            revoked_at: null,
            created_at: '2026-11-01T00:00:00Z',
          })),
        }),
      ),
    ready: visibleText(`${LONG_DESCRIPTION} 0`),
  },
  {
    name: 'access control',
    path: './admin-control',
    setup: (mockApi) =>
      mockApi
        .on('GET', `${REST_V2}/user-domain`, v2({ manageable: true, reason: null }))
        .on('GET', `${REST_V2}/user-domain/accounts`, v2({ accounts: longAccounts }))
        .on(
          'GET',
          `${REST_V2}/admins`,
          v2({
            access_control: {
              prefix: 'nethvoice3',
              groups: {
                full_access: 'nethvoice3-admins',
                dashboard: 'nethvoice3-dashboard',
                users: 'nethvoice3-users',
                trunks: 'nethvoice3-trunks',
                routes: 'nethvoice3-routes',
                phones: 'nethvoice3-phones',
                agents: 'nethvoice3-voiceagents',
                integrations: 'nethvoice3-integrations',
              },
              manageable: true,
              reason: null,
              admins: longAccounts.slice(0, 3).map((account) => ({
                username: account.username,
                display_name: account.display_name,
                source: 'domain',
                permissions: ['users', 'phones', 'trunks', 'routes'],
                groups: ['nethvoice3-users', 'nethvoice3-phones'],
                locked: false,
                editable: true,
                removable: true,
                reason: null,
              })),
              domain_groups: [],
              local_admins: [{ username: LONG_USERNAME, permissions: ['full_access'] }],
            },
          }),
        ),
    ready: visibleText(`${LONG_NAME} 0`),
  },
]

const overflowOf = (page: Page) =>
  page.evaluate(() => {
    const root = document.documentElement
    const main = document.querySelector('main')
    const issues: string[] = []
    const describe = (element: Element) =>
      [
        element.tagName.toLowerCase(),
        element.getAttribute('aria-label') ?? '',
        String(element.className).slice(0, 60),
      ]
        .filter(Boolean)
        .join(' ')

    if (root.scrollWidth > root.clientWidth) {
      issues.push(`page: ${root.scrollWidth - root.clientWidth} px`)
    }
    for (const table of Array.from(main?.querySelectorAll('table') ?? [])) {
      if (table.getClientRects().length === 0) {
        continue
      }
      for (
        let element = table.parentElement;
        element && element !== main;
        element = element.parentElement
      ) {
        if (element.scrollWidth > element.clientWidth + 1) {
          issues.push(
            `${describe(table)}: ${element.scrollWidth - element.clientWidth} px in ${describe(element)}`,
          )
          break
        }
      }
    }
    return issues
  })

for (const locale of ['en-US', 'it-IT']) {
  test.describe(`section pages without horizontal overflow in ${locale}`, () => {
    test.use({ colorScheme: 'light', locale })

    test.beforeEach(({ signedIn, mockApi }) => {
      void signedIn
      mockApi.allowUnmockedCalls()
    })

    for (const section of SECTIONS) {
      test(`fits the ${section.name} page from 1024 px`, async ({ page, mockApi }) => {
        section.setup(mockApi)
        await page.setViewportSize({ width: WIDTHS[0], height: 900 })
        await page.goto(section.path)
        await section.ready(page)

        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 900 })
          await expect
            .configure({ soft: true })
            .poll(() => overflowOf(page), {
              message: `${section.name} at ${width} px`,
              timeout: 3000,
            })
            .toEqual([])
        }
      })
    }
  })
}
