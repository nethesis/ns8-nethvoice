//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import {
  E2E_CREDENTIALS,
  E2E_SIGN_IN_KEY,
  expect,
  mockPermissions,
  mockSignIn,
  mockWizardState,
  REST_V2,
  SETUP_PATH,
  SIGN_IN_PATH,
  test,
  v2,
  v2Error,
} from '../fixtures/mockApi'
import type { Page } from '@playwright/test'
import { mockPhonesApi, TANCREDI } from './phones-data'
import { v2OutboundRouteTemplates } from './routes-data'
import { v2OutboundRoutes, v2Providers, v2Trunks } from './trunks-data'

const LOGOUT_PATH = `${REST_V2}/sessions/current`

const SESSION_PATH = `${REST_V2}/freepbx-sessions`

const INVALID_USER = v2Error(403, 'forbidden', [], 'Forbidden: invalid user')

const DEFAULT_CONFIG = {
  BRAND_NAME: 'NethVoice',
  BRAND_DOCS: 'https://docs.nethvoice.com/it/',
}

const openLogin = async (page: Page, config: Record<string, string> = DEFAULT_CONFIG) => {
  await page.route('**/pbx/config.json', (route) => route.fulfill({ json: config }))
  await page.goto('./login')
  await expect(page.getByRole('img', { name: 'NethVoice logo' })).toBeVisible()
}

const box = async (page: Page, testId: string) => {
  const rect = await page.getByTestId(testId).boundingBox()
  expect(rect).not.toBeNull()
  return rect ?? { x: 0, y: 0, width: 0, height: 0 }
}

const top = async (page: Page, selector: Parameters<Page['locator']>[0]) =>
  (await page.locator(selector).first().boundingBox())?.y ?? Number.NaN

test.describe('login', () => {
  test('redirects an anonymous visitor to the login page', async ({ page, mockApi }) => {
    await page.goto('./dashboard')

    await expect(page).toHaveURL(/\/pbx\/login\?redirect=\/dashboard$/)
    await expect(page.getByRole('heading', { name: 'PBX administration', level: 1 })).toBeVisible()
    expect(mockApi.calls).toEqual([])
  })

  test('validates the form before calling the API', async ({ page, mockApi }) => {
    await page.goto('./login')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page.getByText('Enter your username')).toBeVisible()
    await expect(page.getByText('Enter your password')).toBeVisible()
    expect(mockApi.callsTo('POST', SIGN_IN_PATH)).toHaveLength(0)
  })

  test('keeps the dark password field when the browser fills it in', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await openLogin(page)
    const password = page.locator('input[type=password]')
    const colors = () =>
      password.evaluate((element) => {
        const computed = getComputedStyle(element)
        return {
          background: computed.backgroundColor,
          text: computed.getPropertyValue('-webkit-text-fill-color'),
        }
      })
    const before = await colors()
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('DOM.enable')
    await cdp.send('CSS.enable')
    const { root } = await cdp.send('DOM.getDocument')
    const { nodeId } = await cdp.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector: 'input[type=password]',
    })
    await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['autofill'] })

    const filled = await colors()
    expect(filled.background).not.toBe('rgb(232, 240, 254)')
    expect(filled.text).toBe(before.text)
  })

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`shows the focus ring on the password toggle and the help link (${colorScheme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme })
      await openLogin(page)
      const password = page.getByRole('textbox', { name: 'Password' })
      const toggle = page.getByRole('button', { name: 'Show password' })
      const help = page.getByRole('link', { name: 'Need help?' })
      const passwordBefore = await password.boundingBox()
      const iconBefore = await toggle.locator('svg').boundingBox()

      const style = (element: Element) => {
        const computed = getComputedStyle(element)
        return {
          outline: computed.outlineStyle === 'none' ? 'none' : computed.outlineColor,
          ring: computed.boxShadow,
        }
      }

      await password.focus()
      await page.keyboard.press('Tab')
      await expect(toggle).toBeFocused()
      const toggleStyle = await toggle.evaluate(style)
      expect(toggleStyle.outline).toMatch(/^(none|rgba\(0, 0, 0, 0\))$/)
      expect(toggleStyle.ring).toMatch(/0px 0px 0px 2px/)

      const toggleBox = await toggle.boundingBox()
      expect(toggleBox?.width).toBeGreaterThanOrEqual(24)
      expect(toggleBox?.height).toBeGreaterThanOrEqual(24)
      expect(await toggle.locator('svg').boundingBox()).toMatchObject({
        width: iconBefore?.width,
        height: iconBefore?.height,
      })
      expect(await password.boundingBox()).toEqual(passwordBefore)

      await page.keyboard.press('Tab')
      await page.keyboard.press('Tab')
      await expect(help).toBeFocused()
      const helpStyle = await help.evaluate(style)
      expect(helpStyle.outline).toMatch(/^(none|rgba\(0, 0, 0, 0\))$/)
      expect(helpStyle.ring).toMatch(/0px 0px 0px 4px/)
      const ringColor = (ring: string) => ring.match(/oklch\([^)]*\)/g)?.at(-1)
      expect(ringColor(toggleStyle.ring)).toBeDefined()
      expect(ringColor(toggleStyle.ring)).toBe(ringColor(helpStyle.ring))
    })
  }

  test('signs in, stores the secret key and opens the dashboard', async ({ page, mockApi }) => {
    mockApi.allowUnmockedCalls()

    await page.goto('./login')
    await page.getByRole('textbox', { name: 'Username' }).fill('admin')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page).toHaveURL(/\/pbx\/dashboard$/)
    expect(mockApi.callsTo('POST', SIGN_IN_PATH)[0].body).toEqual({
      username: 'admin',
      password: 'correct-password',
    })
    expect(mockApi.callsTo('POST', '/freepbx/rest/testauth')).toHaveLength(0)

    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('secretkey') ?? '{}'))
    expect(stored).toEqual({ user: 'admin', hash: E2E_SIGN_IN_KEY })
  })

  test('explains that the browser does not let the site keep the session', async ({
    page,
    mockApi,
  }) => {
    await page.addInitScript(() => {
      const setItem = Storage.prototype.setItem
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key === 'secretkey') {
          throw new DOMException('blocked', 'QuotaExceededError')
        }
        setItem.call(this, key, value)
      }
    })
    await page.goto('./login')
    await page.getByRole('textbox', { name: 'Username' }).fill('admin')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(
      page.getByText(
        'The browser does not let this site save data. Allow cookies and site data for this site, then sign in again.',
      ),
    ).toBeVisible()
    await expect(page).toHaveURL(/\/pbx\/login$/)
    expect(mockApi.callsTo('POST', SESSION_PATH)).toHaveLength(0)
  })

  test('opens the FreePBX session only for a superadmin', async ({ page, mockApi }) => {
    mockApi.allowUnmockedCalls()
    mockSignIn(mockApi, ['dashboard'])
    mockPermissions(mockApi, ['dashboard'], 'operator')

    await page.goto('./login')
    await page.getByRole('textbox', { name: 'Username' }).fill('operator')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page).toHaveURL(/\/pbx\/dashboard$/)
    expect(mockApi.callsTo('POST', SESSION_PATH)).toHaveLength(0)
  })

  test('opens the FreePBX session after an administrator with full access that is not read-only signs in', async ({
    page,
    mockApi,
  }) => {
    const sections = ['dashboard', 'users', 'trunks', 'routes', 'phones', 'agents', 'integrations']
    mockApi.allowUnmockedCalls()
    mockSignIn(mockApi, sections, undefined, false, true)
    mockPermissions(mockApi, sections, 'operator', [], {}, true)

    await page.goto('./login')
    await page.getByRole('textbox', { name: 'Username' }).fill('operator')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page).toHaveURL(/\/pbx\/dashboard$/)
    expect(mockApi.callsTo('POST', SESSION_PATH)).toHaveLength(1)
  })

  test('opens the FreePBX session after a superadmin signs in', async ({ page, mockApi }) => {
    mockApi.allowUnmockedCalls()

    await page.goto('./login')
    await page.getByRole('textbox', { name: 'Username' }).fill('admin')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page).toHaveURL(/\/pbx\/dashboard$/)
    expect(mockApi.callsTo('POST', SESSION_PATH)).toHaveLength(1)
  })

  test('remembers the username after sign out and a reload', async ({ page, mockApi }) => {
    mockApi.allowUnmockedCalls()

    await page.goto('./login')
    await page.getByRole('textbox', { name: 'Username' }).fill('admin')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByText('Remember username').click()
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(/\/pbx\/dashboard$/)

    await page.getByRole('button', { name: 'Open account menu' }).click()
    await page.getByRole('menuitem', { name: 'Sign out' }).click()
    await expect(page.getByRole('textbox', { name: 'Username' })).toHaveValue('admin')

    await page.reload()
    await expect(page.getByRole('textbox', { name: 'Username' })).toHaveValue('admin')
    await expect(page.getByRole('checkbox', { name: 'Remember username' })).toBeChecked()
  })

  test('sends the secret key headers on authenticated calls', async ({ page, mockApi }) => {
    mockApi.allowUnmockedCalls()
    let headers: Record<string, string> = {}

    mockApi.on('GET', SETUP_PATH, (request) => {
      headers = request.headers
      return v2({ setup: { step: 13, in_progress: false } })
    })

    await page.goto('./login')
    await page.getByRole('textbox', { name: 'Username' }).fill('admin')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(/\/pbx\/dashboard$/)

    expect(headers.user).toBe('admin')
    expect(headers.secretkey).toBe(E2E_SIGN_IN_KEY)
  })

  test('shows an error on wrong credentials and stays on the page', async ({ page, mockApi }) => {
    mockApi.on('POST', SIGN_IN_PATH, { status: 401, json: { code: 'invalid_credentials' } })

    await page.goto('./login')
    await page.getByRole('textbox', { name: 'Username' }).fill('a.miller')
    await page.getByRole('textbox', { name: 'Password' }).fill('wrong')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page.getByText('Username or password is not correct')).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Password' })).toBeFocused()
    await expect(page).toHaveURL(/\/pbx\/login$/)
    expect(await page.evaluate(() => localStorage.getItem('secretkey'))).toBeNull()
  })

  test('refuses the FreePBX admin account and points to the previous interface', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('POST', SIGN_IN_PATH, { status: 401, json: { code: 'invalid_credentials' } })

    await page.goto('./login')
    await page.getByRole('textbox', { name: 'Username' }).fill('admin')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page.locator('form').getByText('Cannot sign in', { exact: true })).toBeVisible()
    await expect(
      page.getByText(
        'The admin account can only sign in to the previous interface. Sign in with an account of the user domain, or go to the previous interface.',
      ),
    ).toBeVisible()
    await expect(
      page.locator('form').getByRole('button', { name: 'Go to the previous interface' }),
    ).toBeVisible()
    await expect(page.locator('form')).not.toContainText('local')
    await expect(page).toHaveURL(/\/pbx\/login$/)
    expect(mockApi.callsTo('POST', '/freepbx/rest/testauth')).toHaveLength(0)
    expect(await page.evaluate(() => localStorage.getItem('secretkey'))).toBeNull()
  })

  test('signs out stored credentials that no interface accepts any more', async ({
    page,
    mockApi,
    signedIn,
  }) => {
    void signedIn
    mockApi
      .on('GET', `${REST_V2}/me`, INVALID_USER)
      .on('GET', SETUP_PATH, INVALID_USER)
      .on('GET', '/freepbx/rest/configuration/wizard', {
        status: 403,
        json: { error: 'Forbidden: invalid user' },
      })

    await page.goto('./dashboard')

    await expect(page).toHaveURL(/\/pbx\/login/)
    await expect(page.getByText('Access removed')).toBeVisible()
    await expect.poll(() => page.evaluate(() => localStorage.getItem('secretkey'))).toBeNull()
    await expect.poll(() => mockApi.callsTo('DELETE', LOGOUT_PATH).length).toBe(1)
  })

  test('signs in a domain administrator with the username of the account provider', async ({
    page,
    mockApi,
  }) => {
    mockApi.allowUnmockedCalls()
    mockSignIn(mockApi, ['users', 'phones'], 'a.miller')
    mockPermissions(mockApi, ['users', 'phones'], 'a.miller')

    await page.goto('./login')
    await page.getByRole('textbox', { name: 'Username' }).fill('A.Miller')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByText('Remember username').click()
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page).toHaveURL(/\/pbx\/users\/overview$/)
    expect(mockApi.callsTo('POST', SIGN_IN_PATH)[0].body).toEqual({
      username: 'A.Miller',
      password: 'correct-password',
    })
    const stored = await page.evaluate(() => ({
      credentials: JSON.parse(localStorage.getItem('secretkey') ?? '{}'),
      remembered: localStorage.getItem('nethvoiceRememberedUsername'),
    }))
    expect(stored).toEqual({
      credentials: { user: 'a.miller', hash: E2E_SIGN_IN_KEY },
      remembered: 'a.miller',
    })
    expect(mockApi.callsTo('POST', SESSION_PATH)).toHaveLength(0)
    await expect(page.getByRole('link', { name: 'Access control' })).toHaveCount(0)
  })

  for (const { name, status, json, headers, title, description } of [
    {
      name: 'a domain account without access, as wrong credentials',
      status: 401,
      json: { code: 'invalid_credentials' },
      title: 'Cannot sign in',
      description:
        "Username or password is not correct, or the account can't access the administration.",
    },
    {
      name: 'an expired password',
      status: 403,
      json: { code: 'password_expired' },
      title: 'Password expired',
      description: 'Change your password in the NethServer 8 user portal, then sign in again.',
    },
    {
      name: 'a username in conflict with a local administrator',
      status: 403,
      json: { code: 'account_conflict' },
      title: 'Cannot sign in',
      description:
        'Your username is reserved or used by a local account. Ask the NethVoice administrator for help.',
    },
    {
      name: 'too many attempts, with the wait time',
      status: 429,
      json: { code: 'too_many_attempts' },
      headers: { 'Retry-After': '120' },
      title: 'Too many failed attempts',
      description: 'Try again in 2 minutes.',
    },
    {
      name: 'too many attempts, without the wait time',
      status: 429,
      json: { code: 'too_many_attempts' },
      title: 'Too many failed attempts',
      description: 'Wait a few minutes and try again.',
    },
    {
      name: 'an unreachable account provider',
      status: 503,
      json: { code: 'domain_unavailable' },
      title: 'Cannot reach the account provider',
      description: "Users of the domain can't sign in now. Try again in a few minutes.",
    },
  ]) {
    test(`explains ${name}`, async ({ page, mockApi }) => {
      mockApi.on('POST', SIGN_IN_PATH, { status, json, headers })

      await page.goto('./login')
      await page.getByRole('textbox', { name: 'Username' }).fill('a.miller')
      await page.getByRole('textbox', { name: 'Password' }).fill('some-password')
      await page.getByRole('button', { name: 'Sign in' }).click()

      const form = page.locator('form')
      await expect(form.getByText(title, { exact: true })).toBeVisible()
      await expect(form.getByText(description, { exact: true })).toBeVisible()
      await expect(page.getByRole('textbox', { name: 'Password' })).toBeFocused()
      await expect(page).toHaveURL(/\/pbx\/login$/)
      expect(await page.evaluate(() => localStorage.getItem('secretkey'))).toBeNull()
    })
  }

  test('shows the sign-in in progress for the whole request and sends it once', async ({
    page,
    mockApi,
  }) => {
    let answer = () => {}
    mockApi.on('POST', SIGN_IN_PATH, async () => {
      await new Promise<void>((resolve) => (answer = resolve))
      return { status: 503, json: { code: 'domain_unavailable' } }
    })

    await page.goto('./login')
    await page.getByRole('textbox', { name: 'Username' }).fill('a.miller')
    await page.getByRole('textbox', { name: 'Password' }).fill('some-password')
    const signIn = page.getByRole('button', { name: 'Sign in' })
    await signIn.click()

    await expect(signIn).toBeDisabled()
    await page.getByRole('textbox', { name: 'Password' }).press('Enter')
    await page.waitForTimeout(500)
    await expect(signIn).toBeDisabled()
    expect(mockApi.callsTo('POST', SIGN_IN_PATH)).toHaveLength(1)

    answer()
    await expect(page.locator('form').getByText('Cannot reach the account provider')).toBeVisible()
    await expect(signIn).toBeEnabled()
    await page.waitForTimeout(500)
    expect(mockApi.callsTo('POST', SIGN_IN_PATH)).toHaveLength(1)
  })

  test('resumes the setup wizard when it is still in progress', async ({ page, mockApi }) => {
    mockApi.allowUnmockedCalls()
    mockApi
      .on('GET', SETUP_PATH, v2({ setup: { step: 3, in_progress: true } }))
      .on('GET', `${REST_V2}/trunks`, v2Trunks([]))
      .on('GET', `${REST_V2}/providers`, v2Providers([]))

    await page.goto('./login')
    await page.getByRole('textbox', { name: 'Username' }).fill('admin')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page).toHaveURL(/\/pbx\/setup\/trunks$/)
  })

  test('opens the welcome page on a system that was never configured', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('GET', SETUP_PATH, v2({ setup: { step: null, in_progress: true } }))

    await page.goto('./login')
    await page.getByRole('textbox', { name: 'Username' }).fill('admin')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page).toHaveURL(/\/pbx\/setup$/)
    await expect(page.getByRole('heading', { name: /setup wizard/i, level: 1 })).toBeVisible()
  })

  test('signs out when the API rejects the stored secret key', async ({
    page,
    mockApi,
    signedIn,
  }) => {
    void signedIn
    mockWizardState(mockApi, 0)
    mockApi
      .on(
        'GET',
        `${REST_V2}/settings/language`,
        v2Error(401, 'unauthorized', [], 'invalid credentials'),
      )
      .on('GET', `${REST_V2}/outbound-routes/templates`, v2OutboundRouteTemplates(['it']))
      .on('GET', `${REST_V2}/outbound-routes`, v2OutboundRoutes([]))

    await page.goto('./setup/system')

    await expect(page).toHaveURL(/\/pbx\/login/)
    await expect(page.getByText('Session ended')).toBeVisible()
    await expect(
      page.getByText('Your session is no longer valid. Sign in again to continue.'),
    ).toBeVisible()
    await expect.poll(() => mockApi.callsTo('DELETE', LOGOUT_PATH).length).toBe(1)
  })

  test('signs out when the key of a domain administrator has expired', async ({
    page,
    mockApi,
    signedIn,
  }) => {
    void signedIn
    mockWizardState(mockApi, 0)
    mockApi
      .on(
        'GET',
        `${REST_V2}/settings/language`,
        v2Error(401, 'session_expired', [], 'session expired'),
      )
      .on('GET', `${REST_V2}/outbound-routes/templates`, v2OutboundRouteTemplates(['it']))
      .on('GET', `${REST_V2}/outbound-routes`, v2OutboundRoutes([]))

    await page.goto('./setup/system')

    await expect(page).toHaveURL(/\/pbx\/login/)
    await expect(page.getByText('Session expired')).toBeVisible()
    await expect(page.getByText('Sign in again to continue.')).toBeVisible()
  })

  for (const { name, status, json, path } of [
    {
      name: 'an expired key',
      status: 401,
      json: { error: 'Unauthorized: session expired', code: 'session_expired' },
      path: '/trunks',
    },
    {
      name: 'an expired key',
      status: 401,
      json: { error: 'Unauthorized: session expired', code: 'session_expired' },
      path: '/routes',
    },
    {
      name: 'a wrong key',
      status: 403,
      json: { error: 'Forbidden: wrong secret key' },
      path: '/trunks',
    },
  ]) {
    test(`returns to ${path} after signing in again with ${name} on a full page load`, async ({
      page,
      mockApi,
    }) => {
      mockApi.allowUnmockedCalls()
      await page.addInitScript((credentials) => {
        if (!sessionStorage.getItem('e2e-seeded')) {
          sessionStorage.setItem('e2e-seeded', 'true')
          localStorage.setItem('secretkey', JSON.stringify(credentials))
        }
      }, E2E_CREDENTIALS)
      let rejected = true
      const refusal = {
        status,
        json: { code: status, message: json.error, data: { type: json.code ?? 'forbidden' } },
      }
      mockApi.on('GET', `${REST_V2}/me`, () =>
        rejected
          ? refusal
          : v2({
              me: { username: E2E_CREDENTIALS.user, permissions: ['superadmin'], read_only: [] },
            }),
      )
      mockApi.on('GET', SETUP_PATH, () =>
        rejected ? refusal : v2({ setup: { step: 13, in_progress: false } }),
      )

      await page.goto(`.${path}`)

      await expect(page).toHaveURL(new RegExp(`/pbx/login\\?redirect=${path}$`))
      await expect(page.getByText(json.code ? 'Session expired' : 'Session ended')).toBeVisible()
      expect(await page.evaluate(() => localStorage.getItem('secretkey'))).toBeNull()

      rejected = false
      await page.getByRole('textbox', { name: 'Username' }).fill('admin')
      await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
      await page.getByRole('button', { name: 'Sign in' }).click()

      await expect(page).toHaveURL(new RegExp(`/pbx${path}`))
    })
  }

  test('signs out the admin user when Tancredi rejects the stored secret key', async ({
    page,
    mockApi,
    signedIn,
  }) => {
    void signedIn
    mockPhonesApi(mockApi)
    mockApi.on('GET', `${TANCREDI}/models`, {
      status: 403,
      json: {
        type: 'https://nethesis.github.io/tancredi/problems#forbidden',
        title: 'Access to resource is forbidden with current client privileges',
      },
    })

    await page.goto('./phones/models')

    await expect(page).toHaveURL(/\/pbx\/login/)
    await expect(page.getByText('Session ended')).toBeVisible()
  })

  test('follows the redirect when the session is still valid', async ({
    page,
    mockApi,
    signedIn,
  }) => {
    void signedIn
    mockApi
      .on('GET', `${REST_V2}/me/two-factor`, v2({ two_factor: { enabled: false } }))
      .on('GET', `${REST_V2}/me/password`, v2({ password: { manageable: true, reason: null } }))

    await page.goto('./login?redirect=/account')

    await expect(page).toHaveURL(/\/pbx\/account$/)
  })

  test('ignores a redirect outside the application', async ({ page, mockApi }) => {
    mockApi.allowUnmockedCalls()

    await page.goto('./login?redirect=//example.com/')
    await page.getByRole('textbox', { name: 'Username' }).fill('admin')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page).toHaveURL(/\/pbx\/dashboard$/)
  })

  test('opens the setup status error when the setup status cannot be read', async ({
    page,
    mockApi,
  }) => {
    mockApi.allowUnmockedCalls()
    mockApi.on('GET', SETUP_PATH, v2Error(500, 'internal_error'))

    await page.goto('./login')
    await page.getByRole('textbox', { name: 'Username' }).fill('admin')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page).toHaveURL(/\/pbx\/setup$/)
    await expect(page.getByTestId('setup-state-error')).toContainText(
      'Cannot check the setup status',
    )
    await expect(page.getByRole('link', { name: 'Users' })).toHaveCount(0)
  })
})

test.describe('login: layout', () => {
  test('centers the sign in card on the background', async ({ page, mockApi }) => {
    void mockApi
    await page.setViewportSize({ width: 1440, height: 900 })
    await openLogin(page)

    const card = await box(page, 'login-card')
    expect(card.width).toBe(500)
    expect(Math.abs(card.x + card.width / 2 - 720)).toBeLessThanOrEqual(1)
    expect(Math.abs(card.y + card.height / 2 - 450)).toBeLessThanOrEqual(1)
    await expect(page.getByRole('heading', { name: 'Welcome' })).toHaveCount(0)
    await expect(page.getByRole('img', { name: 'NethVoice logo' })).toHaveCount(1)
    await expect(page.getByRole('link', { name: 'Need help?' })).toBeVisible()
  })

  for (const width of [390, 320]) {
    test(`fits a phone ${width} pixels wide without horizontal scrolling`, async ({
      page,
      mockApi,
    }) => {
      void mockApi
      await page.setViewportSize({ width, height: 640 })
      await openLogin(page)

      const card = await box(page, 'login-card')
      expect(card.x).toBe(16)
      expect(card.width).toBe(width - 32)
      const logo = await page.getByRole('img', { name: 'NethVoice logo' }).boundingBox()
      expect((logo?.x ?? 0) + (logo?.width ?? Infinity)).toBeLessThanOrEqual(card.x + card.width)
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true)
      await page.getByRole('button', { name: 'Sign in' }).scrollIntoViewIfNeeded()
      await expect(page.getByRole('button', { name: 'Sign in' })).toBeInViewport()
    })
  }

  test('moves the focus through the form in reading order', async ({ page, mockApi }) => {
    void mockApi
    await openLogin(page)

    await page.getByRole('textbox', { name: 'Username' }).focus()
    for (const control of [
      page.getByRole('textbox', { name: 'Password' }),
      page.getByRole('button', { name: 'Show password' }),
      page.getByRole('checkbox', { name: 'Remember username' }),
      page.getByRole('link', { name: 'Need help?' }),
      page.getByRole('button', { name: 'Sign in' }),
    ]) {
      await page.keyboard.press('Tab')
      await expect(control).toBeFocused()
    }
  })

  test('does not remember the username until asked', async ({ page, mockApi }) => {
    void mockApi
    await openLogin(page)

    await expect(page.getByRole('checkbox', { name: 'Remember username' })).not.toBeChecked()
    await expect(page.getByRole('textbox', { name: 'Username' })).toHaveValue('')
  })

  test('shows the missing values under their fields', async ({ page, mockApi }) => {
    void mockApi
    await openLogin(page)
    await page.getByRole('button', { name: 'Sign in' }).click()

    const usernameMessage = await top(page, 'text=Enter your username')
    const passwordMessage = await top(page, 'text=Enter your password')
    expect(usernameMessage).toBeGreaterThan(await top(page, '#username'))
    expect(usernameMessage).toBeLessThan(await top(page, '#password'))
    expect(passwordMessage).toBeGreaterThan(await top(page, '#password'))
    expect(passwordMessage).toBeLessThan(await top(page, '#remember-username'))
  })

  test('shows wrong credentials at the top of the form', async ({ page, mockApi }) => {
    mockApi.on('POST', SIGN_IN_PATH, { status: 401, json: { code: 'invalid_credentials' } })
    await openLogin(page)
    await page.getByRole('textbox', { name: 'Username' }).fill('admin')
    await page.getByRole('textbox', { name: 'Password' }).fill('wrong')
    await page.getByRole('button', { name: 'Sign in' }).click()

    const notification = page.locator('form').getByText('Cannot sign in', { exact: true })
    await expect(notification).toBeVisible()
    const notificationTop = (await notification.boundingBox())?.y ?? Number.NaN
    expect(notificationTop).toBeGreaterThan(
      (await page.getByRole('heading', { name: 'PBX administration' }).boundingBox())?.y ??
        Number.NaN,
    )
    expect(notificationTop).toBeLessThan(await top(page, '#username'))
  })
})
