//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import {
  expect,
  mockPermissions,
  REST_V2,
  test,
  type MockApi,
  v2,
  v2Error,
} from '../fixtures/mockApi'

const REST = '/freepbx/rest'
const TWO_FACTOR_PATH = `${REST_V2}/me/two-factor`
const OTP_URL =
  'otpauth://totp/NethVoice:alice?algorithm=SHA1&digits=6&period=30&secret=JBSWY3DPEHPK3PXP'
const CODES = ['111111', '222222', '333333', '444444', '555555']

const mockTwoFactor = (mockApi: MockApi, initiallyEnabled = false) => {
  let enabled = initiallyEnabled

  mockApi
    .on('GET', TWO_FACTOR_PATH, () => v2({ two_factor: { enabled } }))
    .on(
      'POST',
      `${TWO_FACTOR_PATH}/setup`,
      v2({ setup: { url: OTP_URL, key: 'JBSWY3DPEHPK3PXP' } }),
    )
    .on('PUT', TWO_FACTOR_PATH, (request) => {
      if ((request.body as { otp: string }).otp !== '123456') {
        return v2Error(400, 'validation_error', [{ key: 'otp', message: 'invalid_otp' }])
      }
      enabled = true
      return v2({ recovery_codes: CODES })
    })
    .on('DELETE', TWO_FACTOR_PATH, (request) => {
      const body = request.body as { password: string; otp: string }

      if (body.password !== 'Invented,pass1') {
        return v2Error(400, 'validation_error', [
          { key: 'password', message: 'incorrect_password' },
        ])
      }
      enabled = false
      return v2()
    })
}

test.describe('account, two-factor authentication', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockPermissions(mockApi, ['users'], 'alice')
    mockApi.on(
      'GET',
      `${REST_V2}/me/password`,
      v2({ password: { manageable: true, reason: null } }),
    )
  })

  test('opens the account settings from the account menu', async ({ page, mockApi }) => {
    mockTwoFactor(mockApi)
    mockApi.on('GET', `${REST}/users/false`, { json: [] })
    mockApi.allowUnmockedCalls()
    await page.goto('./users')
    await page.getByTestId('account-menu').click()
    await page.getByRole('menuitem', { name: 'Account settings' }).click()

    await expect(page).toHaveURL(/\/nethvoice\/account$/)
    await expect(page.getByRole('heading', { name: 'Account settings', level: 1 })).toBeVisible()
    await expect(page.getByTestId('two-factor-status')).toHaveText('Disabled')
  })

  test('enables two-factor authentication and shows the recovery codes once', async ({
    page,
    mockApi,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    mockTwoFactor(mockApi)
    await page.goto('./account')
    await page.getByRole('button', { name: 'Enable two-factor authentication' }).click()

    const drawer = page.getByRole('dialog')
    await expect(drawer.getByTestId('two-factor-qr-code')).toBeVisible()
    await expect(drawer.getByText('JBSWY3DPEHPK3PXP')).toBeVisible()
    const code = drawer.getByRole('textbox', { name: 'Verification code' })
    await expect(code).toBeFocused()

    await drawer.getByRole('button', { name: 'Enable' }).click()
    await expect(drawer.getByText('Enter the verification code')).toBeVisible()
    expect(mockApi.callsTo('PUT', TWO_FACTOR_PATH)).toHaveLength(0)

    await code.fill('000000')
    await drawer.getByRole('button', { name: 'Enable' }).click()
    await expect(drawer.getByText('The code is not correct or has expired')).toBeVisible()
    await expect(code).toBeFocused()

    await code.fill('123456')
    await page.keyboard.press('Enter')
    await expect(drawer.getByText('Two-factor authentication enabled')).toBeVisible()
    await expect(drawer.getByTestId('two-factor-recovery-codes')).toHaveText(CODES.join(''))
    await expect(drawer.getByText("You won't see these codes again")).toBeVisible()

    await drawer.getByRole('button', { name: 'Copy and close' }).click()
    await expect(
      page.getByText('The recovery codes have been copied to your clipboard'),
    ).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CODES.join('\n'))
    await expect(page.getByTestId('two-factor-status')).toHaveText('Enabled')
    await expect(
      page.getByRole('button', { name: 'Disable two-factor authentication' }),
    ).toBeVisible()
  })

  test('reports a setup that cannot start and retries it', async ({ page, mockApi }) => {
    mockTwoFactor(mockApi)
    let fail = true
    mockApi.on('POST', `${TWO_FACTOR_PATH}/setup`, () =>
      fail
        ? v2Error(503, 'two_factor_unavailable')
        : v2({ setup: { url: OTP_URL, key: 'JBSWY3DPEHPK3PXP' } }),
    )
    await page.goto('./account')
    await page.getByRole('button', { name: 'Enable two-factor authentication' }).click()

    const drawer = page.getByRole('dialog')
    await expect(drawer.getByText('Cannot start two-factor authentication setup')).toBeVisible()
    await expect(drawer.getByRole('button', { name: 'Enable' })).toBeDisabled()
    fail = false
    await drawer.getByRole('button', { name: 'Retry' }).click()
    await expect(drawer.getByTestId('two-factor-qr-code')).toBeVisible()
  })

  test('disables two-factor authentication with the password and a code', async ({
    page,
    mockApi,
  }) => {
    mockTwoFactor(mockApi, true)
    await page.goto('./account')
    await expect(page.getByTestId('two-factor-status')).toHaveText('Enabled')
    await page.getByRole('button', { name: 'Disable two-factor authentication' }).click()

    const modal = page.getByRole('dialog')
    await modal.getByRole('button', { name: 'Disable' }).click()
    await expect(modal.getByText('Enter your account password')).toBeVisible()
    expect(mockApi.callsTo('DELETE', TWO_FACTOR_PATH)).toHaveLength(0)

    await modal.getByLabel('Account password').fill('wrong')
    await modal.getByRole('textbox', { name: 'Verification code' }).fill('123456')
    await modal.getByRole('button', { name: 'Disable' }).click()
    await expect(modal.getByText('Incorrect password')).toBeVisible()
    await expect(modal.getByLabel('Account password')).toBeFocused()

    await modal.getByLabel('Account password').fill('Invented,pass1')
    await modal.getByLabel('Account password').press('Enter')
    await expect(page.getByText('Sign-ins ask only for the password')).toBeVisible()
    expect(mockApi.callsTo('DELETE', TWO_FACTOR_PATH).at(-1)?.body).toEqual({
      password: 'Invented,pass1',
      otp: '123456',
    })
    await expect(page.getByTestId('two-factor-status')).toHaveText('Disabled')
  })
})

test.describe('admin control, two-factor authentication', () => {
  test.beforeEach(({ signedIn }) => {
    void signedIn
  })

  test('shows the status and resets it for another administrator', async ({ page, mockApi }) => {
    const admins = [
      {
        username: 'a.miller',
        display_name: 'Anna Miller',
        source: 'domain',
        permissions: ['users'],
        groups: ['nethvoice3-users'],
        locked: false,
        editable: true,
        removable: true,
        reason: null,
        two_factor: true,
      },
      {
        username: 'admin',
        display_name: null,
        source: 'domain_admin',
        permissions: ['superadmin'],
        groups: [],
        locked: false,
        editable: false,
        removable: false,
        reason: 'own_account',
        two_factor: true,
      },
      {
        username: 'c.davis',
        display_name: 'Christopher Davis',
        source: 'domain',
        permissions: ['phones'],
        groups: ['nethvoice3-phones'],
        locked: false,
        editable: true,
        removable: true,
        reason: null,
        two_factor: null,
      },
    ]
    mockApi
      .on('GET', `${REST_V2}/user-domain`, v2({ manageable: true, reason: null }))
      .on('GET', `${REST_V2}/user-domain/accounts`, v2({ accounts: [] }))
      .on('GET', `${REST_V2}/admins`, () =>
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
            admins,
            domain_groups: [],
            local_admins: [],
          },
        }),
      )
      .on('DELETE', `${REST_V2}/admins/:username/two-factor`, () => {
        admins[0].two_factor = false
        return v2()
      })
    await page.goto('./admin-control')

    await expect(page.getByTestId('admin-two-factor-a.miller')).toHaveText('Enabled')
    await expect(page.getByTestId('admin-c.davis')).toContainText('Unknown')
    await expect(page.getByRole('button', { name: 'Actions for admin' })).toHaveCount(0)

    await page
      .getByTestId('admin-a.miller')
      .getByRole('button', { name: /^Actions for/ })
      .click()
    await page.getByRole('menuitem', { name: 'Reset two-factor authentication' }).click()
    const modal = page.getByRole('dialog')
    await expect(
      modal.getByText('Two-factor authentication of a.miller will be disabled'),
    ).toBeVisible()
    await expect(modal.getByText('Account settings')).toBeVisible()
    await modal.getByRole('button', { name: 'Reset' }).click()

    await expect(
      page.getByText('Two-factor authentication of a.miller has been disabled'),
    ).toBeVisible()
    expect(mockApi.callsTo('DELETE', `${REST_V2}/admins/a.miller/two-factor`)).toHaveLength(1)
    await expect(page.getByTestId('admin-two-factor-a.miller')).toHaveText('Disabled')

    await page
      .getByTestId('admin-c.davis')
      .getByRole('button', { name: /^Actions for/ })
      .click()
    await expect(
      page.getByRole('menuitem', { name: 'Reset two-factor authentication' }),
    ).toHaveCount(0)
  })
})
