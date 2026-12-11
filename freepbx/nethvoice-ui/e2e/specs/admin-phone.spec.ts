//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import { expect, REST_V2, test, type MockApi, v2, v2Error } from '../fixtures/mockApi'
import { asV2, LIVE_EXTENSIONS, LIVE_USERS } from './dashboard-data'
import { mockGroupsApi } from './groups-data'

const SESSION_PATH = `${REST_V2}/admin-phone/sessions`

const SESSION = {
  extension: '770000',
  secret: 'e2e-sip-secret',
  display_name: 'Admin (test)',
  sip_host: '127.0.0.1',
  sip_port: 5060,
  cti_host: 'cti.example.org',
  reloading: false,
  trunk_calls: true,
}

const EXPECTED_CONFIG = Buffer.from(
  'cti.example.org:::770000:e2e-sip-secret:127.0.0.1:5060',
).toString('base64')

const RENEWED_CONFIG = Buffer.from(
  'cti.example.org:::770000:e2e-renewed-secret:127.0.0.1:5060',
).toString('base64')

const mockOverview = (mockApi: MockApi) =>
  mockGroupsApi(mockApi)
    .on(
      'GET',
      LIVE_EXTENSIONS,
      asV2('extensions', {
        json: { '300': { status: 'online', codecs: [] } },
      }),
    )
    .on(
      'GET',
      LIVE_USERS,
      asV2('users', {
        json: {
          'a.miller': {
            name: 'Anna Miller',
            username: 'a.miller',
            main_presence: 'online',
            presence: 'online',
            endpoints: {
              mainextension: [{ id: '300' }],
              extension: [{ id: '300', type: 'webrtc' }],
            },
          },
        },
      }),
    )
    .on('GET', '/tancredi/api/v1/models', {
      json: [{ name: 'fanvil-X4U', display_name: 'Fanvil X4U Pro' }],
    })

const island = (page: Page) => page.getByTestId('phone-island-stub')

test.describe('administrator phone', () => {
  test.beforeEach(async ({ signedIn }) => {
    void signedIn
  })

  test('registers the phone automatically and stops it on sign out', async ({ page, mockApi }) => {
    mockApi.allowUnmockedCalls()
    await page.goto('./dashboard')

    await expect(island(page)).toHaveAttribute('data-config', EXPECTED_CONFIG)
    await expect(island(page)).toHaveAttribute('data-display-name', 'Admin (test)')
    expect(mockApi.callsTo('POST', SESSION_PATH)).toHaveLength(1)
    await expect(page.getByRole('button', { name: /Enable phone|Disable phone/ })).toHaveCount(0)
    expect(
      await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })),
    ).not.toContain('e2e-sip-secret')

    await page.getByRole('button', { name: 'Open account menu' }).click()
    await page.getByRole('menuitem', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/\/login/)
    await expect(island(page)).toHaveCount(0)
  })

  test('explains why the phone cannot connect', async ({ page, mockApi }) => {
    mockOverview(mockApi).on('POST', SESSION_PATH, v2Error(500, 'internal_error'))
    await page.goto('./users/overview')

    await page.getByRole('button', { name: 'Show details of Anna Miller' }).click()
    await page.getByRole('button', { name: 'Call', exact: true }).hover()

    await expect(
      page.getByRole('tooltip', {
        name: 'Cannot connect the phone: The server could not complete the request (error 500). Try again later. Call again to retry.',
      }),
    ).toBeVisible()
    await expect(island(page)).toHaveCount(0)
  })

  test('shows a lost connection', async ({ page, mockApi }) => {
    await page.addInitScript(() => Reflect.set(window, 'phoneIslandStubFailure', true))
    mockOverview(mockApi)
    await page.goto('./users/overview')

    await page.getByRole('button', { name: 'Show details of Anna Miller' }).click()

    await expect(page.getByTestId('call-disabled-reason')).toHaveText(
      'The phone cannot connect to the PBX and keeps trying',
    )
    await expect(page.getByRole('button', { name: 'Call', exact: true })).toBeDisabled()
  })

  test('asks for new credentials when the old ones are refused', async ({ page, mockApi }) => {
    await page.addInitScript(
      (config) => Reflect.set(window, 'phoneIslandStubRejectedConfig', config),
      EXPECTED_CONFIG,
    )
    let sessions = 0
    mockOverview(mockApi).on('POST', SESSION_PATH, () => {
      sessions += 1
      return v2(
        { session: { ...SESSION, secret: sessions === 1 ? SESSION.secret : 'e2e-renewed-secret' } },
        201,
      )
    })
    await page.goto('./users/overview')

    await expect(island(page)).toHaveAttribute('data-config', RENEWED_CONFIG)
    expect(mockApi.callsTo('POST', SESSION_PATH)).toHaveLength(2)

    await page.getByRole('button', { name: 'Show details of Anna Miller' }).click()
    const callButton = page.getByRole('button', { name: 'Call', exact: true })
    await expect(callButton).toBeEnabled()
    await callButton.click()
    await expect(island(page)).toHaveAttribute('data-calls', '300')
    expect(mockApi.callsTo('POST', SESSION_PATH)).toHaveLength(2)
  })

  test('leaves the phone to another browser that took it, without error toasts', async ({
    page,
    mockApi,
  }) => {
    let sessions = 0
    mockOverview(mockApi).on('POST', SESSION_PATH, () =>
      v2({ session: { ...SESSION, secret: `e2e-secret-${++sessions}` } }, 201),
    )
    await page.goto('./users/overview')
    await expect(island(page)).toHaveCount(1)
    const lose = () =>
      page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent('phone-island-alert-set', { detail: { type: 'webrtc_down' } }),
        ),
      )
    const registered = async (config: number) => {
      await expect(island(page)).toHaveAttribute(
        'data-config',
        Buffer.from(`cti.example.org:::770000:e2e-secret-${config}:127.0.0.1:5060`).toString(
          'base64',
        ),
      )
      await page.waitForTimeout(300)
    }

    await registered(1)
    await lose()
    await registered(2)
    expect(mockApi.callsTo('POST', SESSION_PATH)).toHaveLength(2)

    await lose()
    await expect(island(page)).toHaveCount(0)
    await page.getByRole('button', { name: 'Show details of Anna Miller' }).click()
    await expect(page.getByRole('button', { name: 'Use the phone in this tab' })).toBeVisible()
    await page.getByRole('button', { name: 'Call', exact: true }).hover()
    await expect(
      page.getByRole('tooltip', { name: 'Your test phone is in use in another browser' }),
    ).toBeVisible()
    await expect(page.getByText('Cannot connect administrator phone')).toHaveCount(0)
    await expect(page.getByText('Administrator phone reconnected')).toHaveCount(0)
    expect(mockApi.callsTo('POST', SESSION_PATH)).toHaveLength(2)

    await page.getByRole('button', { name: 'Use the phone in this tab' }).click()
    await registered(3)
    expect(mockApi.callsTo('POST', SESSION_PATH)).toHaveLength(3)
  })

  test('keeps the phone of this browser across reloads and leaves it to another browser that took it', async ({
    page,
    mockApi,
  }) => {
    let inUse = false
    mockOverview(mockApi).on('POST', SESSION_PATH, () =>
      inUse
        ? v2Error(409, 'admin_phone_in_use')
        : v2({ session: { ...SESSION, reused: true } }, 201),
    )
    await page.goto('./users/overview')
    await expect(island(page)).toHaveCount(1)
    await page.reload()
    await expect(island(page)).toHaveCount(1)

    const bodies = mockApi.callsTo('POST', SESSION_PATH).map((call) => call.body)
    expect(bodies).toHaveLength(2)
    expect(bodies[0]).toEqual({
      holder_token: expect.stringMatching(/^[0-9a-f]{32}$/),
      take_over: true,
    })
    expect(bodies[1]).toEqual(bodies[0])
    expect(
      await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })),
    ).not.toContain('e2e-sip-secret')

    inUse = true
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent('phone-island-alert-set', { detail: { type: 'webrtc_down' } }),
      ),
    )
    await expect(island(page)).toHaveCount(0)
    expect(mockApi.callsTo('POST', SESSION_PATH).at(-1)?.body).toEqual({
      holder_token: (bodies[0] as { holder_token: string }).holder_token,
    })
    await page.getByRole('button', { name: 'Show details of Anna Miller' }).click()
    await expect(page.getByRole('button', { name: 'Use the phone in this tab' })).toBeVisible()
    await expect(page.getByText('Cannot connect administrator phone')).toHaveCount(0)

    inUse = false
    await page.getByRole('button', { name: 'Use the phone in this tab' }).click()
    await expect(island(page)).toHaveCount(1)
    expect(mockApi.callsTo('POST', SESSION_PATH).at(-1)?.body).toEqual(bodies[0])
  })

  test('keeps the island out of sight until the phone is registered', async ({ page, mockApi }) => {
    await page.addInitScript(() => Reflect.set(window, 'phoneIslandStubFailure', true))
    mockOverview(mockApi)
    await page.goto('./users/overview')

    await expect(island(page)).toHaveCount(1)
    await expect(page.getByTestId('phone-island-host')).toHaveClass(/invisible/)
    await expect(page.getByTestId('phone-island-host')).toHaveAttribute('aria-hidden', 'true')
  })

  test('shows the island only during a call', async ({ page, mockApi }) => {
    mockOverview(mockApi)
    await page.goto('./users/overview')
    const host = page.getByTestId('phone-island-host')

    await page.getByRole('button', { name: 'Show details of Anna Miller' }).click()
    const callButton = page.getByRole('button', { name: 'Call', exact: true })
    await expect(callButton).toBeEnabled()
    // Registered and idle: its alerts must not cover the page.
    await expect(island(page)).toHaveCount(1)
    await expect(host).toHaveClass(/invisible/)
    await expect(host).toHaveAttribute('aria-hidden', 'true')

    await callButton.click()
    await expect(island(page)).toHaveAttribute('data-calls', '300')
    await expect(host).not.toHaveClass(/invisible/)
    await page.getByRole('button', { name: 'Hang up' }).click()
    await expect(host).toHaveClass(/invisible/)
  })

  test('shows the test phone as being prepared while the PBX creates it', async ({
    page,
    mockApi,
  }) => {
    mockOverview(mockApi).on(
      'POST',
      SESSION_PATH,
      v2({ session: { ...SESSION, extension: '770001', reloading: true } }, 201),
    )
    await page.goto('./users/overview')

    await page.getByRole('button', { name: 'Show details of Anna Miller' }).click()
    await page.getByRole('button', { name: 'Call', exact: true }).hover()
    await expect(
      page.getByRole('tooltip', {
        name: 'Preparing your test phone 770001. This can take a few minutes.',
      }),
    ).toBeVisible()
    await expect(
      page.getByRole('tooltip', { name: 'Call 300 from the administrator phone' }),
    ).toBeVisible({ timeout: 15_000 })
  })

  test('calls the operator from the overview', async ({ page, mockApi }) => {
    mockOverview(mockApi)
    await page.goto('./users/overview')

    await page.getByRole('button', { name: 'Show details of Anna Miller' }).click()
    const callButton = page.getByRole('button', { name: 'Call', exact: true })

    await callButton.hover()
    await expect(
      page.getByRole('tooltip', { name: 'Call 300 from the administrator phone' }),
    ).toBeVisible()

    await callButton.click()

    await expect(island(page)).toHaveAttribute('data-calls', '300')
    await expect(callButton).toBeDisabled()

    await page.evaluate(() => window.dispatchEvent(new CustomEvent('phone-island-call-end')))
    await expect(callButton).toBeEnabled()
    await callButton.click()
    await expect(island(page)).toHaveAttribute('data-calls', '300,300')
    expect(mockApi.callsTo('POST', SESSION_PATH)).toHaveLength(1)
  })

  test('moves the phone to the last opened tab and back on request', async ({ page, mockApi }) => {
    mockOverview(mockApi)
    await page.goto('./users/overview')
    await expect(island(page)).toHaveCount(1)

    const second = await page.context().newPage()
    await mockApi.install(second)
    await second.goto('./users/overview')

    await expect(island(second)).toHaveCount(1)
    await expect(island(page)).toHaveCount(0)

    await page.getByRole('button', { name: 'Show details of Anna Miller' }).click()
    await page.getByRole('button', { name: 'Use the phone in this tab' }).click()

    await expect(island(page)).toHaveCount(1)
    await expect(island(second)).toHaveCount(0)

    await second.reload()

    await expect(island(second)).toHaveCount(1)
    await expect(island(page)).toHaveCount(0)
    await second.close()
  })

  test('takes the phone back and calls from a number in another tab', async ({ page, mockApi }) => {
    mockOverview(mockApi).on('POST', SESSION_PATH, v2({ session: SESSION }, 201))
    await page.goto('./users/overview')
    await expect(island(page)).toHaveCount(1)

    const second = await page.context().newPage()
    await mockApi.install(second)
    await second.goto('./users/overview')
    await expect(island(page)).toHaveCount(0)

    await page.getByRole('button', { name: 'Call 300', exact: true }).click()

    await expect(island(page)).toHaveAttribute('data-calls', '300')
    await expect(island(second)).toHaveCount(0)
    await second.close()
  })

  test('does not take the phone from a tab in a call', async ({ page, mockApi }) => {
    mockOverview(mockApi).on('POST', SESSION_PATH, v2({ session: SESSION }, 201))
    await page.goto('./users/overview')
    await page.getByRole('button', { name: 'Call 300', exact: true }).click()
    await expect(island(page)).toHaveAttribute('data-calls', '300')

    const second = await page.context().newPage()
    await mockApi.install(second)
    await second.goto('./users/overview')
    await second.getByRole('button', { name: 'Show details of Anna Miller' }).click()

    await expect(second.getByTestId('call-disabled-reason')).toHaveText(
      'Your test phone is in a call in another tab',
    )
    await expect(second.getByRole('button', { name: 'Call', exact: true })).toBeDisabled()
    await expect(second.getByRole('button', { name: 'Use the phone in this tab' })).toHaveCount(0)
    await expect(island(page)).toHaveAttribute('data-calls', '300')
    await expect(island(second)).toHaveCount(0)

    await island(page).getByRole('button', { name: 'Hang up' }).click()

    await expect(island(second)).toHaveCount(1)
    await expect(island(page)).toHaveCount(0)
    await second.close()
  })

  test('explains a call in progress before the status of the devices', async ({
    page,
    mockApi,
  }) => {
    mockOverview(mockApi)
      .on(
        'GET',
        LIVE_EXTENSIONS,
        asV2('extensions', {
          json: { '300': { status: 'online', codecs: [] }, '301': { status: 'busy', codecs: [] } },
        }),
      )
      .on(
        'GET',
        LIVE_USERS,
        asV2('users', {
          json: {
            'a.miller': {
              name: 'Anna Miller',
              username: 'a.miller',
              main_presence: 'online',
              presence: 'online',
              endpoints: {
                mainextension: [{ id: '300' }],
                extension: [{ id: '300', type: 'webrtc' }],
              },
            },
            'b.smith': {
              name: 'Bob Smith',
              username: 'b.smith',
              main_presence: 'busy',
              presence: 'busy',
              endpoints: {
                mainextension: [{ id: '301' }],
                extension: [{ id: '301', type: 'webrtc' }],
              },
            },
          },
        }),
      )
      .on('POST', SESSION_PATH, v2({ session: SESSION }, 201))
    await page.goto('./users/overview')
    await page.getByRole('button', { name: 'Call 300', exact: true }).click()
    await expect(island(page)).toHaveAttribute('data-calls', '300')

    await page.getByRole('button', { name: 'Show details of Bob Smith' }).click()
    await expect(page.getByTestId('call-disabled-reason')).toHaveText(
      'A call is already in progress',
    )

    const second = await page.context().newPage()
    await mockApi.install(second)
    await second.goto('./users/overview')
    await second.getByRole('button', { name: 'Show details of Bob Smith' }).click()
    await expect(second.getByTestId('call-disabled-reason')).toHaveText(
      'Your test phone is in a call in another tab',
    )

    await island(page).getByRole('button', { name: 'Hang up' }).click()
    await expect(page.getByTestId('call-disabled-reason')).toHaveText('No device online to call')
    await expect(page.getByRole('button', { name: 'Call', exact: true })).toBeDisabled()
    await second.close()
  })

  test('resumes the phone after a reload', async ({ page, mockApi }) => {
    mockOverview(mockApi)
    await page.goto('./users/overview')
    await expect(island(page)).toHaveCount(1)

    await page.reload()

    await expect(island(page)).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Use the phone in this tab' })).toHaveCount(0)
  })

  test('keeps the phone usable while the operator details are open', async ({ page, mockApi }) => {
    mockOverview(mockApi).on('POST', SESSION_PATH, v2({ session: SESSION }, 201))
    await page.goto('./users/overview')

    await page.getByRole('button', { name: 'Show details of Anna Miller' }).click()
    const callButton = page.getByRole('button', { name: 'Call', exact: true })
    await callButton.click()
    await expect(callButton).toBeDisabled()

    await island(page).getByRole('button', { name: 'Hang up' }).click()

    await expect(callButton).toBeEnabled()
    await expect(page.getByRole('heading', { name: 'Operator details' })).toBeVisible()
  })

  test('calls an online device from its number in the card', async ({ page, mockApi }) => {
    mockOverview(mockApi)
      .on(
        'GET',
        LIVE_EXTENSIONS,
        asV2('extensions', {
          json: {
            '91300': { status: 'online', codecs: [] },
            '92300': { status: 'offline', codecs: [] },
            '93300': { status: 'busy', codecs: [] },
          },
        }),
      )
      .on(
        'GET',
        LIVE_USERS,
        asV2('users', {
          json: {
            'a.miller': {
              name: 'Anna Miller',
              username: 'a.miller',
              main_presence: 'online',
              presence: 'online',
              endpoints: {
                mainextension: [{ id: '300' }],
                extension: [
                  { id: '91300', type: 'webrtc' },
                  { id: '92300', type: 'mobile' },
                  { id: '93300', type: 'physical' },
                ],
              },
            },
          },
        }),
      )
      .on('POST', SESSION_PATH, v2({ session: SESSION }, 201))
    await page.goto('./users/overview')

    await expect(page.getByRole('button', { name: /92300/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /93300/ })).toHaveCount(0)
    await expect(page.getByTestId('call-number-text')).toHaveText(['92300', '93300'])

    await page.getByRole('button', { name: 'Call 91300', exact: true }).click()

    await expect(island(page)).toHaveAttribute('data-calls', '91300')
  })

  test('calls a single online device from the call menu', async ({ page, mockApi }) => {
    mockOverview(mockApi)
      .on(
        'GET',
        LIVE_EXTENSIONS,
        asV2('extensions', {
          json: {
            '300': { status: 'online', codecs: [] },
            '91300': { status: 'online', codecs: [] },
            '92300': { status: 'offline', codecs: [] },
          },
        }),
      )
      .on(
        'GET',
        LIVE_USERS,
        asV2('users', {
          json: {
            'a.miller': {
              name: 'Anna Miller',
              username: 'a.miller',
              main_presence: 'online',
              presence: 'online',
              endpoints: {
                mainextension: [{ id: '300' }],
                extension: [
                  { id: '91300', type: 'webrtc' },
                  { id: '92300', type: 'mobile' },
                ],
              },
            },
          },
        }),
      )
      .on('POST', SESSION_PATH, v2({ session: SESSION }, 201))
    await page.goto('./users/overview')

    await page.getByRole('button', { name: 'Show details of Anna Miller' }).click()
    await page.getByRole('button', { name: 'Call a device' }).click()

    await expect(page.getByRole('menuitem')).toHaveText(['91300'])
    await page.getByRole('menuitem', { name: '91300' }).click()

    await expect(island(page)).toHaveAttribute('data-calls', '91300')
  })
})

test.describe('administrator phone after the sign-in', () => {
  test('opens one phone session at each sign-in', async ({ page, mockApi }) => {
    mockApi.allowUnmockedCalls()
    await page.goto('./login')
    await page.getByRole('textbox', { name: 'Username' }).fill('admin')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page).toHaveURL(/\/pbx\/dashboard$/)
    await expect(island(page)).toHaveAttribute('data-config', EXPECTED_CONFIG)
    await page.waitForTimeout(1000)
    expect(mockApi.callsTo('POST', SESSION_PATH)).toHaveLength(1)

    await page.getByRole('button', { name: 'Open account menu' }).click()
    await page.getByRole('menuitem', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/\/login/)
    await page.getByRole('textbox', { name: 'Username' }).fill('admin')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(/\/pbx\/dashboard$/)
    await expect(island(page)).toHaveAttribute('data-config', EXPECTED_CONFIG)
    await page.waitForTimeout(1000)
    expect(mockApi.callsTo('POST', SESSION_PATH)).toHaveLength(2)
  })
})
