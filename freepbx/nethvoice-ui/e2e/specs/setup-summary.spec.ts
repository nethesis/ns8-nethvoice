//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import {
  expect,
  mockWizardState,
  REST_V2,
  SETUP_COMPLETE_PATH,
  SETUP_PATH,
  test,
  type MockApi,
  v2,
  v2Error,
  v2Users,
} from '../fixtures/mockApi'
import {
  DASHBOARD_COUNTERS,
  DASHBOARD_PHONES,
  GROUPS,
  LIVE_EXTENSIONS,
  LIVE_TRUNKS,
  LIVE_USERS,
  USER_LIMITS,
} from './dashboard-data'
import { v2InboundRoutes, v2OutboundRouteTemplates, v2PbxLanguage } from './routes-data'
import { ISDN_GATEWAY, v2Gateways, v2OutboundRoutes, v2Trunks } from './trunks-data'

const USERS = [
  { id: '1', username: 'a.miller', displayname: 'Anna Miller', default_extension: '300' },
  { id: '2', username: 'b.jones', displayname: 'Bob Jones', default_extension: '301' },
  { id: '3', username: 'c.smith', displayname: 'Carl Smith', default_extension: 'none' },
]

const TRUNKS = [
  {
    trunkid: 2,
    tech: 'pjsip',
    name: 'TWT-0212345678',
    outcid: '+390212345678',
    provider: 'twt',
    disabled: 'off',
    username: 'twt-user',
    details: { codecs: 'alaw', sip_server: 'sip.example.com' },
  },
]

const INBOUND_ROUTES = {
  destinations: {},
  routes: [
    { extension: '+39 02 1234567', cidnum: '', description: 'Main office number' },
    { extension: '+39 02 1234580', cidnum: '', description: 'Sales department' },
  ],
}

const TWT = { trunkid: 2, name: 'TWT-0212345678' }

const OUTBOUND_ROUTES = [
  { route_id: 1, name: 'national_it', trunks: [TWT] },
  { route_id: 2, name: 'cellphone_it', trunks: [TWT] },
  { route_id: 3, name: 'international_it', trunks: [TWT] },
  { route_id: 4, name: 'toll_it', trunks: [TWT] },
]

const mockSummary = (mockApi: MockApi) =>
  mockApi
    .on(
      'GET',
      `${REST_V2}/settings/language`,
      v2PbxLanguage({ it: { default: true }, en: { default: false } }),
    )
    .on('GET', `${REST_V2}/users`, v2Users(USERS))
    .on('GET', `${REST_V2}/trunks`, v2Trunks(TRUNKS))
    .on('GET', `${REST_V2}/gateways`, v2Gateways([]))
    .on('GET', `${REST_V2}/inbound-routes`, v2InboundRoutes(INBOUND_ROUTES))
    .on('GET', `${REST_V2}/outbound-routes`, v2OutboundRoutes(OUTBOUND_ROUTES))
    .on('GET', `${REST_V2}/outbound-routes/templates`, v2OutboundRouteTemplates(['it', 'en']))

const mockDashboard = (mockApi: MockApi) => {
  for (const path of [
    DASHBOARD_COUNTERS,
    GROUPS,
    DASHBOARD_PHONES,
    USER_LIMITS,
    LIVE_EXTENSIONS,
    LIVE_TRUNKS,
    LIVE_USERS,
  ]) {
    mockApi.on('GET', path, v2Error(503, 'service_unavailable'))
  }
}

const section = (page: Page, title: string) =>
  page.locator('section').filter({ has: page.getByRole('heading', { name: title }) })

const voipTrunks = (page: Page) =>
  section(page, '3. Trunks').getByTestId('setup-summary-voip-trunks')

const physicalTrunks = (page: Page) =>
  section(page, '3. Trunks').getByTestId('setup-summary-physical-trunks')

test.describe('setup wizard: summary', () => {
  test.beforeEach(async ({ page, signedIn, mockApi }) => {
    void signedIn
    mockWizardState(mockApi, 12)
    mockSummary(mockApi)
    await page.addInitScript(() => localStorage.setItem('nethvoiceSetupCountry', 'it'))
  })

  test('summarizes what was configured', async ({ page }) => {
    await page.goto('./setup/summary')

    await expect(page.getByText('Step 6/6')).toBeVisible()
    await expect(section(page, '1. System settings')).toContainText('PBX country: Italy')
    await expect(section(page, '1. System settings')).toContainText('PBX language: Italian')
    await expect(section(page, '2. Extensions')).toContainText('2 of 3 users have an extension.')
    await expect(physicalTrunks(page)).toContainText('No physical trunks configured')
    await expect(voipTrunks(page)).toContainText('TWT-0212345678')
    await expect(voipTrunks(page)).toContainText('+390212345678')
    await expect(section(page, '4. Inbound routes')).toContainText(
      'Main office number: +39 02 1234567',
    )
    await expect(section(page, '5. Outbound routes')).toContainText('National: TWT-0212345678')
    await expect(page.getByText('Some settings may need attention')).toHaveCount(0)
  })

  test('numbers one section per setup step, with the VoIP and the physical trunks together', async ({
    page,
  }) => {
    await page.goto('./setup/summary')

    await expect(page.getByRole('heading', { level: 2 })).toHaveText([
      '1. System settings',
      '2. Extensions',
      '3. Trunks',
      '4. Inbound routes',
      '5. Outbound routes',
    ])
    await expect(section(page, '3. Trunks').getByRole('heading', { level: 3 })).toHaveText([
      'VoIP trunks',
      'Physical trunks',
    ])
  })

  test('names the physical trunks by manufacturer and model', async ({ page, mockApi }) => {
    mockApi.on('GET', `${REST_V2}/gateways`, v2Gateways([ISDN_GATEWAY]))
    await page.goto('./setup/summary')

    const physical = physicalTrunks(page)
    await expect(physical).toContainText('Patton TRINITY ISDN 2 Porte 192.168.10.20')
    await expect(physical.getByText('Patton TRINITY ISDN 2 Porte')).toHaveClass(/font-medium/)
  })

  test('shows the country saved on the server even when the routes are of another country', async ({
    page,
    mockApi,
  }) => {
    mockWizardState(mockApi, 12, true, 'de')
    mockApi.on(
      'GET',
      `${REST_V2}/outbound-routes/templates`,
      v2OutboundRouteTemplates(['it', 'en', 'de']),
    )
    await page.goto('./setup/summary')

    await expect(section(page, '1. System settings')).toContainText('PBX country: Germany')
  })

  test('shows the country of the existing outbound routes', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('nethvoiceSetupCountry', 'en'))
    await page.goto('./setup/summary')

    await expect(section(page, '5. Outbound routes')).toContainText('National: TWT-0212345678')
    await expect(section(page, '1. System settings')).toContainText('PBX country: Italy')
    await expect(section(page, '1. System settings')).not.toContainText('United Kingdom')
  })

  test('shows the country chosen in this browser when there are no outbound routes', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('GET', `${REST_V2}/outbound-routes`, v2OutboundRoutes([]))
    await page.addInitScript(() => localStorage.setItem('nethvoiceSetupCountry', 'en'))
    await page.goto('./setup/summary')

    await expect(section(page, '5. Outbound routes')).toContainText('No outbound routes')
    await expect(section(page, '1. System settings')).toContainText('PBX country: United Kingdom')
  })

  test('warns about missing pieces, once for the outbound calls without trunks', async ({
    page,
    mockApi,
  }) => {
    mockApi
      .on('GET', `${REST_V2}/users`, v2Users([USERS[2]]))
      .on('GET', `${REST_V2}/trunks`, v2Trunks([]))
      .on('GET', `${REST_V2}/inbound-routes`, v2InboundRoutes({ destinations: [], routes: [] }))
      .on(
        'GET',
        `${REST_V2}/outbound-routes`,
        v2OutboundRoutes([{ route_id: 1, name: 'national_it', trunks: [] }]),
      )

    await page.goto('./setup/summary')

    await expect(page.getByText('Some settings may need attention')).toBeVisible()
    await expect(page.getByText('No user has an extension')).toBeVisible()
    await expect(page.getByText('No trunks can be used')).toBeVisible()
    await expect(page.getByText('No inbound routes are configured')).toBeVisible()
    await expect(page.getByText('No outbound route has trunks')).toHaveCount(0)
    await expect(page.getByText('Some outbound routes have no trunks')).toHaveCount(0)
    await expect(section(page, '5. Outbound routes')).toContainText('National: No trunks')
  })

  test('marks the disabled trunks and gateways and warns only once when none can be used', async ({
    page,
    mockApi,
  }) => {
    const PATTON = { trunkid: 5, name: 'Patton_106ca3_isdn_1' }

    mockApi
      .on(
        'GET',
        `${REST_V2}/trunks`,
        v2Trunks([
          { ...TRUNKS[0], disabled: 'on' },
          { trunkid: 5, tech: 'dahdi', name: PATTON.name, disabled: 'on' },
        ]),
      )
      .on(
        'GET',
        `${REST_V2}/gateways`,
        v2Gateways([
          {
            id: 1,
            model: 3,
            manufacturer: 'Patton',
            name: 'Patton SN4141',
            mac: '00:A0:BA:10:6C:A3',
            ipv4_new: '192.168.1.50',
            trunks_isdn: [{ name: 5, type: 'pp' }],
          },
        ]),
      )
      .on(
        'GET',
        `${REST_V2}/outbound-routes`,
        v2OutboundRoutes([
          { route_id: 1, name: 'national_it', trunks: [PATTON] },
          { route_id: 2, name: 'cellphone_it', trunks: [TWT, PATTON] },
          { route_id: 3, name: 'international_it', trunks: [] },
        ]),
      )

    await page.goto('./setup/summary')

    await expect(page.getByText('No trunks can be used')).toBeVisible()
    await expect(page.getByText('Some outbound routes have no trunks')).toHaveCount(0)
    await expect(physicalTrunks(page)).toContainText('Patton SN4141 192.168.1.50 (Disabled)')
    await expect(section(page, '5. Outbound routes').getByRole('listitem')).toHaveText([
      'National: Patton_106ca3_isdn_1 (Disabled)',
      'Cellphone: TWT-0212345678 (Disabled), Patton_106ca3_isdn_1 (Disabled)',
      'International: No trunks',
    ])
  })

  test('leaves out the AI agents trunk and warns when no trunk can be used', async ({
    page,
    mockApi,
  }) => {
    mockApi.on(
      'GET',
      `${REST_V2}/trunks`,
      v2Trunks([
        { ...TRUNKS[0], disabled: 'on' },
        {
          trunkid: 3,
          tech: 'pjsip',
          name: 'VoiceAgentTrunk_2',
          outcid: '',
          provider: 'satellite-agent',
          disabled: 'off',
          username: '',
          details: { codecs: 'alaw', sip_server: 'agents.example.com' },
        },
      ]),
    )

    await page.goto('./setup/summary')

    await expect(voipTrunks(page)).toContainText('TWT-0212345678')
    await expect(voipTrunks(page)).toContainText('(Disabled)')
    await expect(voipTrunks(page)).not.toContainText('VoiceAgentTrunk_2')
    await expect(page.getByText('No trunks can be used')).toBeVisible()
  })

  test('lists the inbound routes in the order of the routes table', async ({ page, mockApi }) => {
    mockApi.on(
      'GET',
      `${REST_V2}/inbound-routes`,
      v2InboundRoutes({
        destinations: [],
        routes: [
          { extension: '0211223344', cidnum: '', description: 'Second' },
          { extension: '7777', cidnum: '', description: 'First' },
        ],
      }),
    )

    await page.goto('./setup/summary')

    await expect(section(page, '4. Inbound routes').getByRole('listitem')).toHaveText([
      'First: 7777',
      'Second: 0211223344',
    ])
  })

  test('reports a section that cannot be loaded and retries it', async ({ page, mockApi }) => {
    let failing = true
    let held = false
    let release: () => void = () => undefined
    const released = new Promise<void>((resolve) => (release = resolve))

    mockApi.on('GET', `${REST_V2}/inbound-routes`, async () => {
      if (held) {
        await released
      }
      return failing ? v2Error(500, 'internal_error') : v2InboundRoutes(INBOUND_ROUTES)
    })

    await page.goto('./setup/summary')
    await expect(section(page, '4. Inbound routes')).toContainText('Cannot load data')
    const failedCalls = mockApi.callsTo('GET', `${REST_V2}/inbound-routes`).length

    held = true
    failing = false
    await section(page, '4. Inbound routes').getByRole('button', { name: 'Retry' }).click()
    await expect
      .poll(() => mockApi.callsTo('GET', `${REST_V2}/inbound-routes`).length)
      .toBeGreaterThan(failedCalls)
    release()

    await expect(section(page, '4. Inbound routes')).toContainText('Sales department')
  })

  test('keeps a section when reading it again fails', async ({ page, mockApi }) => {
    let failing = false

    mockApi.on('GET', `${REST_V2}/inbound-routes`, () =>
      failing ? v2Error(500, 'internal_error') : v2InboundRoutes(INBOUND_ROUTES),
    )

    await page.goto('./setup/summary')
    await expect(section(page, '4. Inbound routes')).toContainText('Sales department')

    failing = true
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

    await expect(section(page, '4. Inbound routes')).toContainText('Cannot load data')
    await expect(section(page, '4. Inbound routes')).toContainText('Sales department')
  })

  test('completes the setup once and opens the dashboard', async ({ page, mockApi }) => {
    let release: () => void = () => undefined
    const completed = new Promise<void>((resolve) => {
      release = resolve
    })

    mockDashboard(mockApi)
    mockApi.on('POST', SETUP_COMPLETE_PATH, async () => {
      await completed
      return v2({ setup: { step: 13, in_progress: false } })
    })

    await page.goto('./setup/summary')
    await expect(section(page, '5. Outbound routes')).toContainText('National')

    const finish = page.getByRole('button', { name: 'Finish setup' })

    await finish.click()
    const modal = page.getByRole('dialog', { name: 'Finish setup' })
    await expect(modal).toContainText('Asterisk will restart')
    await modal.getByRole('button', { name: 'Finish', exact: true }).click()
    await expect(page.getByText('Applying the configuration to NethVoice…')).toBeVisible()
    await finish.click({ force: true })
    mockApi.on('GET', SETUP_PATH, v2({ setup: { step: 13, in_progress: false } }))
    release()

    await expect(page).toHaveURL(/\/nethvoice\/dashboard$/)
    expect(mockApi.callsTo('POST', SETUP_COMPLETE_PATH)).toHaveLength(1)
    expect(mockApi.callsTo('PUT', SETUP_PATH)).toHaveLength(0)
    expect(await page.evaluate(() => localStorage.getItem('nethvoiceSetupCountry'))).toBe('')
  })

  test('opens the dashboard when only reading the completed setup again fails', async ({
    page,
    mockApi,
  }) => {
    let reads = 0

    mockDashboard(mockApi)
    mockApi.on('GET', SETUP_PATH, () => {
      if (mockApi.callsTo('POST', SETUP_COMPLETE_PATH).length === 0) {
        return v2({ setup: { step: 12, in_progress: true } })
      }
      reads += 1
      return reads === 1
        ? v2Error(500, 'internal_error', [], 'busy')
        : v2({ setup: { step: 13, in_progress: false } })
    })

    await page.goto('./setup/summary')
    await expect(section(page, '5. Outbound routes')).toContainText('National')
    await page.getByRole('button', { name: 'Finish setup' }).click()
    await page
      .getByRole('dialog', { name: 'Finish setup' })
      .getByRole('button', { name: 'Finish', exact: true })
      .click()

    await expect(page).toHaveURL(/\/nethvoice\/dashboard$/)
    await expect(page.getByText('Cannot complete setup')).toHaveCount(0)
  })

  test('does not restart a setup completed in another session', async ({ page, mockApi }) => {
    mockDashboard(mockApi)

    await page.goto('./setup/summary')
    await expect(section(page, '5. Outbound routes')).toContainText('National')
    mockApi.on('GET', SETUP_PATH, v2({ setup: { step: 13, in_progress: false } }))

    await page.getByRole('button', { name: 'Finish setup' }).click()
    await page
      .getByRole('dialog', { name: 'Finish setup' })
      .getByRole('button', { name: 'Finish', exact: true })
      .click()

    await expect(page).toHaveURL(/\/nethvoice\/dashboard$/)
    await expect(page.getByText('Setup already completed')).toBeVisible()
    expect(mockApi.callsTo('POST', SETUP_COMPLETE_PATH)).toHaveLength(0)
  })

  test('stays on the summary and shows the error when completion fails', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('POST', SETUP_COMPLETE_PATH, v2Error(500, 'internal_error'))

    await page.goto('./setup/summary')
    await page.getByRole('button', { name: 'Finish setup' }).click()
    await page
      .getByRole('dialog', { name: 'Finish setup' })
      .getByRole('button', { name: 'Finish', exact: true })
      .click()

    await expect(page.getByText('Cannot complete setup')).toBeVisible()
    await expect(page).toHaveURL(/\/nethvoice\/setup\/summary$/)
    await expect(page.getByRole('button', { name: 'Finish setup' })).toBeEnabled()
  })

  test('asks for confirmation before finishing and can be cancelled', async ({ page, mockApi }) => {
    await page.goto('./setup/summary')
    await page.getByRole('button', { name: 'Finish setup' }).click()

    const modal = page.getByRole('dialog', { name: 'Finish setup' })
    await expect(modal).toContainText('NethVoice CTI will restart too')
    await modal.getByRole('button', { name: 'Cancel' }).click()

    await expect(modal).toBeHidden()
    await expect(page).toHaveURL(/\/nethvoice\/setup\/summary$/)
    expect(mockApi.callsTo('POST', SETUP_COMPLETE_PATH)).toHaveLength(0)
  })

  for (const width of [1440, 390]) {
    test(`opens the confirmation with the focus on Cancel at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await page.goto('./setup/summary')
      await page.getByRole('button', { name: 'Finish setup' }).click()

      const modal = page.getByRole('dialog', { name: 'Finish setup' })
      await expect(modal.getByRole('button', { name: 'Cancel' })).toBeFocused()
      await expect(modal.getByRole('button', { name: 'Finish', exact: true })).not.toBeFocused()
      await page.keyboard.press('Enter')

      await expect(modal).toHaveCount(0)
      await expect(page).toHaveURL(/\/nethvoice\/setup\/summary$/)
    })
  }

  test('returns the focus to Finish setup when the dialog is closed with Esc', async ({ page }) => {
    await page.goto('./setup/summary')
    const finish = page.getByRole('button', { name: 'Finish setup' })
    await finish.click()

    const modal = page.getByRole('dialog', { name: 'Finish setup' })
    await expect(modal.getByRole('heading', { name: 'Finish setup' })).toBeVisible()
    await page.keyboard.press('Escape')

    await expect(modal).toHaveCount(0)
    await expect(finish).toBeFocused()
  })
})

test.describe('setup wizard: summary in Italian on a phone', () => {
  test.use({ locale: 'it-IT', viewport: { width: 390, height: 844 } })

  test.beforeEach(async ({ page, signedIn, mockApi }) => {
    void signedIn
    mockWizardState(mockApi, 12)
    mockSummary(mockApi)
    await page.addInitScript(() => localStorage.setItem('nethvoiceSetupCountry', 'it'))
  })

  test('keeps the finish button on one line and both buttons inside the page', async ({ page }) => {
    await page.goto('./setup/summary')

    const finish = page.getByRole('button', { name: 'Completa la configurazione' })
    await expect(finish).toBeVisible()
    const previous = page.getByRole('button', { name: 'Indietro' })
    expect((await finish.boundingBox())?.height).toBe((await previous.boundingBox())?.height)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBe(0)
    for (const button of [finish, previous]) {
      const box = await button.boundingBox()
      expect(box?.x).toBeGreaterThanOrEqual(24)
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390 - 24)
    }
  })
})
