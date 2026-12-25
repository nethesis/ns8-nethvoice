//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import {
  E2E_SIGN_IN_KEY,
  expect,
  type MockHandler,
  mockSignIn,
  REST_V2,
  SIGN_IN_PATH,
  test,
  type MockApi,
  v2,
  v2Error,
  v2Invalid,
} from '../fixtures/mockApi'
import { mockTrunksApi } from './trunks-data'

const RECOVERY_CODES = ['11111111', '22222222', '33333333', '44444444', '55555555', '66666666']

const SETUP = {
  url: 'otpauth://totp/NethVoice:a.miller?secret=JBSWY3DPEHPK3PXP&issuer=NethVoice',
  key: 'JBSWY3DPEHPK3PXP',
}

const ROTATED_KEY = 'fedcba9876543210fedcba9876543210fedcba98'

const SESSION_EXPIRED = v2Error(401, 'session_expired')

// The refusal of the server during the enrollment, as the version 2 API wraps it (AuthMiddleware
// answers {code, message}, NethvoiceV2EnvelopeMiddleware moves the code to data.type).
const SETUP_REQUIRED = v2Error(
  403,
  'two_factor_setup_required',
  [],
  'Set up two-factor authentication to continue',
)

// The routes that the server allows during the enrollment (NETHVOICE_TWO_FACTOR_SETUP_ROUTES).
const SETUP_STATUS_ERROR = 'Cannot check the setup status'

const SETUP_ROUTES = [
  `GET ${REST_V2}/me`,
  `GET ${REST_V2}/me/two-factor`,
  `POST ${REST_V2}/me/two-factor/setup`,
  `PUT ${REST_V2}/me/two-factor`,
  `DELETE ${REST_V2}/sessions/current`,
]

type EnrollmentOptions = { permissions?: string[]; pending?: boolean; ready?: Promise<void> }

const mockEnrollment = (
  mockApi: MockApi,
  { permissions = ['users'], pending: initiallyPending = true, ready }: EnrollmentOptions = {},
) => {
  let pending = initiallyPending
  let gated = true
  let sessionKey = E2E_SIGN_IN_KEY
  // The server rotates the key when two-factor authentication is enabled: the old one stops working.
  const withSession =
    (handler: MockHandler): MockHandler =>
    (request) =>
      request.headers.secretkey === sessionKey ? handler(request) : SESSION_EXPIRED

  mockSignIn(mockApi, permissions, 'a.miller', true)
  mockApi
    // Like AuthMiddleware: during the enrollment every other route is refused.
    .gate((request) =>
      gated &&
      pending &&
      request.path.startsWith(`${REST_V2}/`) &&
      request.headers.secretkey === sessionKey &&
      !SETUP_ROUTES.includes(`${request.method} ${request.path}`)
        ? SETUP_REQUIRED
        : null,
    )
    .on('POST', SIGN_IN_PATH, () => {
      sessionKey = E2E_SIGN_IN_KEY
      return {
        json: {
          user: 'a.miller',
          secretkey: E2E_SIGN_IN_KEY,
          permissions,
          read_only: [],
          administrator: permissions.includes('superadmin'),
          two_factor_required: pending,
          two_factor_setup_required: pending,
          freepbx_access: permissions.includes('superadmin'),
          source: 'domain',
        },
      }
    })
    .on(
      'GET',
      `${REST_V2}/me`,
      withSession(async () => {
        if (!pending && ready) {
          await ready
        }
        return v2({
          me: {
            username: 'a.miller',
            permissions,
            read_only: [],
            administrator: permissions.includes('superadmin'),
            two_factor_required: true,
            two_factor_setup_required: pending,
            freepbx_access: permissions.includes('superadmin'),
          },
        })
      }),
    )
    .on(
      'GET',
      `${REST_V2}/setup`,
      withSession(() => v2({ setup: { step: 13, in_progress: false, country: null } })),
    )
    .on(
      'POST',
      `${REST_V2}/me/two-factor/setup`,
      withSession(() => v2({ setup: SETUP })),
    )
    .on(
      'PUT',
      `${REST_V2}/me/two-factor`,
      withSession((request) => {
        if ((request.body as { otp: string }).otp !== '123456') {
          return v2Invalid([{ key: 'otp', message: 'invalid_otp' }])
        }
        pending = false
        sessionKey = ROTATED_KEY
        return v2({ recovery_codes: RECOVERY_CODES, secretkey: ROTATED_KEY })
      }),
    )
    .on(
      'POST',
      `${REST_V2}/freepbx-sessions`,
      withSession(() => v2(null)),
    )
    .allowUnmockedCalls()
  return {
    replaceSession: () => (sessionKey = ROTATED_KEY),
    requireSetup: () => (pending = true),
    // For the specs that refuse single routes by themselves.
    openGate: () => (gated = false),
  }
}

const signIn = async (page: Page, path = './login') => {
  await page.goto(path)
  await page.getByRole('textbox', { name: 'Username' }).fill('a.miller')
  await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
}

const setupPage = (page: Page) => page.getByTestId('two-factor-setup')

const recordUrls = (page: Page) => {
  const urls: string[] = []
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) {
      urls.push(frame.url())
    }
  })
  return urls
}

test.describe('mandatory two-factor authentication at sign-in', () => {
  test('sets up two-factor authentication before entering the app', async ({ page, mockApi }) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    mockEnrollment(mockApi)
    const urls = recordUrls(page)
    await signIn(page)

    await expect(page).toHaveURL(/\/pbx\/two-factor-setup$/)
    const setup = setupPage(page)
    await expect(
      setup.getByRole('heading', { name: 'Set up two-factor authentication' }),
    ).toBeVisible()
    await expect(setup).toContainText(
      'The NethVoice administrator requires two-factor authentication for your account.',
    )
    await expect(page.getByRole('navigation')).toHaveCount(0)
    expect(mockApi.callsTo('POST', `${REST_V2}/freepbx-sessions`)).toHaveLength(0)

    await setup.getByRole('button', { name: 'Next' }).click()
    await expect(setup.getByRole('heading', { name: 'Scan the QR code' })).toBeVisible()
    await expect(setup.getByTestId('two-factor-qr-code')).toBeVisible()
    await expect(setup).toContainText(SETUP.key)

    await setup.getByRole('button', { name: 'Next' }).click()
    const code = setup.getByRole('textbox', { name: 'Verification code' })
    await expect(code).toBeFocused()
    await code.fill('000000')
    await setup.getByRole('button', { name: 'Enable' }).click()
    await expect(setup.getByText('The code is not correct or has expired')).toBeVisible()

    await code.fill('123456')
    await setup.getByRole('button', { name: 'Enable' }).click()
    await expect(setup.getByRole('heading', { name: 'Save the recovery codes' })).toBeVisible()
    await expect(setup.getByTestId('two-factor-recovery-codes').getByRole('listitem')).toHaveText(
      RECOVERY_CODES,
    )
    await expect(setup).toContainText(
      'If you lose the device and the codes, ask the NethVoice administrator to reset your two-factor authentication from Access control.',
    )

    const download = page.waitForEvent('download')
    await setup.getByRole('button', { name: 'Download codes' }).click()
    expect((await download).suggestedFilename()).toBe('recovery-codes.txt')
    await setup.getByRole('button', { name: 'Copy codes' }).click()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      RECOVERY_CODES.join('\n'),
    )

    await setup.getByRole('button', { name: 'Continue to NethVoice' }).click()
    await expect(page).toHaveURL(/\/pbx\/users(\/[a-z]+)?$/)
    await expect(page.getByRole('link', { name: 'Users and groups' }).first()).toBeVisible()
    expect(urls.filter((url) => url.includes('no-access'))).toEqual([])
    await expect(page.getByTestId('toast-notifications')).not.toContainText(SETUP_STATUS_ERROR)
    expect(
      await page.evaluate(() => JSON.parse(localStorage.getItem('secretkey') ?? 'null')),
    ).toEqual({ user: 'a.miller', hash: ROTATED_KEY })
  })

  test('asks nothing but the setup routes while the setup is pending', async ({
    page,
    mockApi,
  }) => {
    // With the system alerts of the app shell, which read the subscription limits.
    await page.addInitScript(() => Reflect.set(window, 'e2eSystemAlerts', true))
    mockEnrollment(mockApi)
    await signIn(page)

    const setup = setupPage(page)
    await expect(
      setup.getByRole('heading', { name: 'Set up two-factor authentication' }),
    ).toBeVisible()
    await setup.getByRole('button', { name: 'Next' }).click()
    await expect(setup.getByRole('heading', { name: 'Scan the QR code' })).toBeVisible()

    const asked = mockApi.calls
      .filter((call) => call.path.startsWith(`${REST_V2}/`))
      .map((call) => `${call.method} ${call.path}`)
    expect(asked.filter((call) => !SETUP_ROUTES.includes(call))).toEqual([])
    await expect(page.getByTestId('toast-notifications')).toBeEmpty()
  })

  test('keeps the setup when the same user signed in before it was required', async ({
    page,
    mockApi,
  }) => {
    const enrollment = mockEnrollment(mockApi, { pending: false })
    const urls = recordUrls(page)
    await signIn(page)
    await expect(page).toHaveURL(/\/pbx\/users(\/[a-z]+)?$/)
    await page.getByRole('button', { name: 'Open account menu' }).click()
    await page.getByRole('menuitem', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/\/pbx\/login$/)
    enrollment.requireSetup()
    const setupReads = mockApi.callsTo('GET', `${REST_V2}/setup`).length

    await page.getByRole('textbox', { name: 'Username' }).fill('a.miller')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    const setup = setupPage(page)
    await expect(setup).toBeVisible()
    await expect(page).toHaveURL(/\/pbx\/two-factor-setup$/)
    await setup.getByRole('button', { name: 'Next' }).click()
    await setup.getByRole('button', { name: 'Next' }).click()
    // The permissions of the previous session must not start the reads refused during the setup.
    expect(mockApi.callsTo('GET', `${REST_V2}/setup`)).toHaveLength(setupReads)
    await setup.getByRole('textbox', { name: 'Verification code' }).fill('123456')
    await setup.getByRole('button', { name: 'Enable' }).click()
    await setup.getByRole('button', { name: 'Continue to NethVoice' }).click()
    await expect(page).toHaveURL(/\/pbx\/users(\/[a-z]+)?$/)

    expect(urls.filter((url) => url.includes('no-access'))).toEqual([])
    await expect(page.getByTestId('toast-notifications')).not.toContainText(SETUP_STATUS_ERROR)
  })

  test('returns to the requested page after the setup', async ({ page, mockApi }) => {
    mockEnrollment(mockApi, { permissions: ['users', 'phones'] })
    await signIn(page, './login?redirect=/phones')

    await expect(page).toHaveURL(/\/pbx\/two-factor-setup\?redirect=\/phones$/)
    const setup = setupPage(page)
    await setup.getByRole('button', { name: 'Next' }).click()
    await setup.getByRole('button', { name: 'Next' }).click()
    await setup.getByRole('textbox', { name: 'Verification code' }).fill('123456')
    await setup.getByRole('button', { name: 'Enable' }).click()
    await setup.getByRole('button', { name: 'Continue to NethVoice' }).click()

    await expect(page).toHaveURL(/\/pbx\/phones(\/[a-z]+)?$/)
  })

  test('signs out when the session was replaced during the setup', async ({ page, mockApi }) => {
    const enrollment = mockEnrollment(mockApi)
    await signIn(page)

    const setup = setupPage(page)
    await setup.getByRole('button', { name: 'Next' }).click()
    await setup.getByRole('button', { name: 'Next' }).click()
    enrollment.replaceSession()
    await setup.getByRole('textbox', { name: 'Verification code' }).fill('123456')
    await setup.getByRole('button', { name: 'Enable' }).click()

    await expect(page).toHaveURL(/\/pbx\/login/)
    await expect(page.getByText('Session expired')).toBeVisible()
    await expect.poll(() => page.evaluate(() => localStorage.getItem('secretkey'))).toBeNull()
  })

  test('opens the FreePBX session of the administrator after the setup', async ({
    page,
    mockApi,
  }) => {
    mockEnrollment(mockApi, { permissions: ['superadmin'] })
    await signIn(page)

    const setup = setupPage(page)
    await expect(setup).toContainText(
      'Two-factor authentication is required for the NethVoice administrator.',
    )
    await setup.getByRole('button', { name: 'Next' }).click()
    await setup.getByRole('button', { name: 'Next' }).click()
    await setup.getByRole('textbox', { name: 'Verification code' }).fill('123456')
    await setup.getByRole('button', { name: 'Enable' }).click()

    await expect(setup.getByRole('heading', { name: 'Save the recovery codes' })).toBeVisible()
    await expect(setup).toContainText(
      'If you lose the device and the codes, reset two-factor authentication from the NethVoice settings of the cluster administration, in Administration access.',
    )
    await expect(setup).not.toContainText('ask the NethVoice administrator')
    await expect.poll(() => mockApi.callsTo('POST', `${REST_V2}/freepbx-sessions`).length).toBe(1)
  })

  test('leaves the setup only once the new session is ready', async ({ page, mockApi }) => {
    let release = () => {}
    const ready = new Promise<void>((resolve) => (release = resolve))
    mockEnrollment(mockApi, { ready })
    await signIn(page)

    const setup = setupPage(page)
    await setup.getByRole('button', { name: 'Next' }).click()
    await setup.getByRole('button', { name: 'Next' }).click()
    await setup.getByRole('textbox', { name: 'Verification code' }).fill('123456')
    await setup.getByRole('button', { name: 'Enable' }).click()
    await expect(setup.getByRole('heading', { name: 'Save the recovery codes' })).toBeVisible()

    const proceed = setup.getByRole('button', { name: 'Continue to NethVoice' })
    await expect(proceed).toBeDisabled()
    release()
    await expect(proceed).toBeEnabled()
    await proceed.click()
    await expect(page).toHaveURL(/\/pbx\/users(\/[a-z]+)?$/)
  })

  test('keeps the setup after a reload and for every address', async ({ page, mockApi }) => {
    mockEnrollment(mockApi)
    await signIn(page)
    await expect(page).toHaveURL(/\/pbx\/two-factor-setup$/)

    await page.reload()
    await expect(setupPage(page)).toBeVisible()

    await page.goto('./phones')
    await expect(page).toHaveURL(/\/pbx\/two-factor-setup\?redirect=\/phones$/)
    await expect(setupPage(page)).toBeVisible()
    expect(mockApi.callsTo('GET', `${REST_V2}/setup`)).toHaveLength(0)
  })

  test('sends to the setup a session that the API refuses', async ({ page, mockApi }) => {
    mockEnrollment(mockApi)
    await page.addInitScript((key) => {
      localStorage.setItem('secretkey', JSON.stringify({ user: 'a.miller', hash: key }))
    }, E2E_SIGN_IN_KEY)
    let pendingNow = false
    mockApi.on('GET', `${REST_V2}/me`, () => {
      const answer = v2({
        me: {
          username: 'a.miller',
          permissions: ['users'],
          read_only: [],
          administrator: false,
          two_factor_required: true,
          two_factor_setup_required: pendingNow,
        },
      })
      pendingNow = true
      return answer
    })

    const urls = recordUrls(page)
    await page.goto('./users')

    await expect(page).toHaveURL(/\/pbx\/two-factor-setup/)
    await expect(setupPage(page)).toBeVisible()
    await expect(page.getByTestId('toast-notifications')).not.toContainText(SETUP_STATUS_ERROR)
    expect(urls.filter((url) => url.includes('no-access'))).toEqual([])
  })

  test('sends to the setup when a section call is refused mid-session', async ({
    page,
    mockApi,
  }) => {
    mockEnrollment(mockApi).openGate()
    await page.addInitScript((key) => {
      localStorage.setItem('secretkey', JSON.stringify({ user: 'a.miller', hash: key }))
    }, E2E_SIGN_IN_KEY)
    let meCalls = 0
    mockApi.on('GET', `${REST_V2}/me`, () =>
      v2({
        me: {
          username: 'a.miller',
          permissions: ['users'],
          read_only: [],
          administrator: false,
          two_factor_required: meCalls++ > 0,
          two_factor_setup_required: meCalls > 1,
        },
      }),
    )
    mockApi.on(
      'GET',
      `${REST_V2}/setup`,
      v2({ setup: { step: 13, in_progress: false, country: null } }),
    )
    mockApi.on('GET', `${REST_V2}/users`, SETUP_REQUIRED)

    await page.goto('./users/users')

    await expect(page).toHaveURL(/\/pbx\/two-factor-setup\?redirect=\/users\/users$/)
    await expect(setupPage(page)).toBeVisible()
    await expect(page.getByTestId('toast-notifications')).not.toContainText(SETUP_STATUS_ERROR)
  })

  test('sends an open page to the setup at the first refused request, without errors', async ({
    page,
    mockApi,
  }) => {
    const enrollment = mockEnrollment(mockApi, { permissions: ['users', 'trunks'], pending: false })
    await page.addInitScript((key) => {
      localStorage.setItem('secretkey', JSON.stringify({ user: 'a.miller', hash: key }))
    }, E2E_SIGN_IN_KEY)
    mockTrunksApi(mockApi, { trunks: [], gateways: [] })
    // Not even for a moment: an error shown before the redirect would flash on the page.
    await page.addInitScript(() => {
      new MutationObserver(() => {
        if (
          /Cannot retrieve|Set up two-factor authentication to continue/.test(
            document.body.innerText,
          )
        ) {
          Reflect.set(window, 'errorShown', true)
        }
      }).observe(document, { childList: true, subtree: true, characterData: true })
    })

    await page.goto('./trunks/voip')
    await expect(page.getByRole('heading', { name: 'Trunks', exact: true })).toBeVisible()
    // The heading shows before the requests of the page: wait for them, or the first refused
    // request would be one of them instead of the one made by the click.
    await expect(page.getByText('No VoIP trunks configured')).toBeVisible()
    await expect
      .poll(() => mockApi.callsTo('POST', `${REST_V2}/admin-phone/sessions`).length)
      .toBe(1)
    // The administrator requires two-factor authentication: from now on the server refuses every
    // other route with the real envelope, and the permissions say so only when read again.
    enrollment.requireSetup()
    await page.getByRole('navigation').getByRole('link', { name: 'Users and groups' }).click()

    await expect(page).toHaveURL(/\/pbx\/two-factor-setup\?redirect=\/users/)
    await expect(setupPage(page)).toBeVisible()
    await expect(page.getByText(/Cannot retrieve/)).toHaveCount(0)
    await expect(page.getByText('Set up two-factor authentication to continue')).toHaveCount(0)
    await expect(page.getByTestId('toast-notifications')).toBeEmpty()
    expect(await page.evaluate(() => Reflect.get(window, 'errorShown') ?? false)).toBe(false)
  })

  test('asks to sign in again when two-factor authentication is already enabled', async ({
    page,
    mockApi,
  }) => {
    mockEnrollment(mockApi)
    mockApi.on('POST', `${REST_V2}/me/two-factor/setup`, v2Error(409, 'already_enabled'))
    await signIn(page)

    await setupPage(page).getByRole('button', { name: 'Next' }).click()

    await expect(page).toHaveURL(/\/pbx\/login$/)
    await expect(page.getByTestId('sign-in-again')).toContainText(
      'Two-factor authentication is already enabled for your account. Sign in again with a code of your authenticator app.',
    )
    expect(mockApi.callsTo('DELETE', `${REST_V2}/sessions/current`)).toHaveLength(1)
    await expect.poll(() => page.evaluate(() => localStorage.getItem('secretkey'))).toBeNull()
  })

  test('signs out from the setup', async ({ page, mockApi }) => {
    mockEnrollment(mockApi)
    await signIn(page)

    await setupPage(page).getByRole('button', { name: 'Sign out' }).click()

    await expect(page).toHaveURL(/\/pbx\/login$/)
    expect(mockApi.callsTo('DELETE', `${REST_V2}/sessions/current`)).toHaveLength(1)
    expect(mockApi.callsTo('POST', SIGN_IN_PATH)).toHaveLength(1)
  })
})
