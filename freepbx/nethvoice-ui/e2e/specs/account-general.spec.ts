//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { E2E_CREDENTIALS, expect, mockPermissions, REST_V2, test, v2 } from '../fixtures/mockApi'

const FULL_ACCESS = ['dashboard', 'users', 'trunks', 'routes', 'phones', 'agents', 'integrations']

const readLocale = (user: string) =>
  JSON.parse(localStorage.getItem(`preferences-${user}`) ?? '{}').locale ?? null

const readTheme = (user: string) =>
  JSON.parse(localStorage.getItem(`preferences-${user}`) ?? '{}').theme ?? null

test.describe('account, general', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockApi
      .on('GET', `${REST_V2}/me/two-factor`, v2({ two_factor: { enabled: false } }))
      .on('GET', `${REST_V2}/me/password`, v2({ password: { manageable: true, reason: null } }))
  })

  test('shows the interface language first and applies a new one at once', async ({ page }) => {
    await page.goto('./account')

    const headings = page.getByRole('main').getByRole('heading', { level: 2 })
    await expect(headings).toHaveText([
      'Interface language',
      'Interface theme',
      'Profile',
      'Change password',
      'Two-factor authentication',
    ])
    const language = page.getByRole('button', { name: /^Language/ })
    await expect(language).toContainText('English')

    await language.click()
    await expect(page.getByRole('option')).toHaveText(['English', 'Italiano'])
    await page.getByRole('option', { name: 'Italiano' }).click()

    await expect(
      page.getByRole('heading', { name: 'Impostazioni account', level: 1 }),
    ).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'it')
    expect(await page.evaluate(readLocale, E2E_CREDENTIALS.user)).toBe('it')

    await page.reload()
    await expect(
      page.getByRole('heading', { name: 'Impostazioni account', level: 1 }),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: /^Lingua/ })).toContainText('Italiano')
  })

  test('uses the language saved by the signed-in user', async ({ page }) => {
    await page.addInitScript((user) => {
      localStorage.setItem('lastUser', 'someone.else')
      localStorage.setItem('preferences-someone.else', JSON.stringify({ locale: 'en' }))
      localStorage.setItem(`preferences-${user}`, JSON.stringify({ locale: 'it' }))
    }, E2E_CREDENTIALS.user)
    await page.goto('./account')

    await expect(
      page.getByRole('heading', { name: 'Impostazioni account', level: 1 }),
    ).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'it')
  })

  test('picks the theme from cards and keeps it in sync with the account menu', async ({
    page,
  }) => {
    await page.goto('./account')
    const html = page.locator('html')
    const picker = page.getByRole('group', { name: 'Theme' })
    const light = picker.getByRole('radio', { name: 'Light' })
    const dark = picker.getByRole('radio', { name: 'Dark' })
    const system = picker.getByRole('radio', { name: 'System' })

    await expect(picker.getByRole('radio')).toHaveCount(3)
    await expect(system).toBeChecked()
    await expect(html).toHaveClass(/\bdark\b/)

    await picker.getByText('Light', { exact: true }).click()
    await expect(light).toBeChecked()
    await expect(html).not.toHaveClass(/\bdark\b/)
    expect(await page.evaluate(readTheme, E2E_CREDENTIALS.user)).toBe('light')

    await page.reload()
    await expect(light).toBeChecked()
    await expect(html).not.toHaveClass(/\bdark\b/)

    await page.getByRole('button', { name: 'Open account menu' }).click()
    await page.getByRole('menuitem', { name: 'Switch to dark theme' }).click()
    await expect(dark).toBeChecked()
    await expect(html).toHaveClass(/\bdark\b/)

    await system.focus()
    await page.keyboard.press('Space')
    await expect(system).toBeChecked()
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(html).not.toHaveClass(/\bdark\b/)
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(html).toHaveClass(/\bdark\b/)
  })

  test('offers the language to an administrator with one section', async ({ page, mockApi }) => {
    mockPermissions(mockApi, ['users'], 'alice')
    await page.goto('./account')

    await expect(page.getByRole('heading', { name: 'Interface language' })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Language/ })).toContainText('English')
  })
})

test.describe('account menu, advanced settings', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockApi.allowUnmockedCalls()
  })

  test('opens the advanced settings in a new tab for the superadmin', async ({
    page,
    context,
    mockApi,
  }) => {
    await context.route('**/freepbx/admin/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<html></html>' }),
    )
    await page.goto('./dashboard')
    await expect.poll(() => mockApi.callsTo('POST', `${REST_V2}/freepbx-sessions`).length).toBe(1)
    await page.getByRole('button', { name: 'Open account menu' }).click()

    const popupPromise = page.waitForEvent('popup')
    await page.getByRole('menuitem', { name: 'Open advanced settings' }).click()
    const popup = await popupPromise

    expect(new URL(popup.url()).pathname).toBe('/freepbx/admin/')
  })

  test('opens the advanced settings for an administrator with full access that is not read-only', async ({
    page,
    context,
    mockApi,
  }) => {
    await context.route('**/freepbx/admin/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<html></html>' }),
    )
    mockPermissions(mockApi, FULL_ACCESS, 'operator', [], {}, true)
    await page.goto('./dashboard')
    await expect.poll(() => mockApi.callsTo('POST', `${REST_V2}/freepbx-sessions`).length).toBe(1)
    await page.getByRole('button', { name: 'Open account menu' }).click()

    const popupPromise = page.waitForEvent('popup')
    await page.getByRole('menuitem', { name: 'Open advanced settings' }).click()
    const popup = await popupPromise

    expect(new URL(popup.url()).pathname).toBe('/freepbx/admin/')
  })

  test('is not offered to an administrator with every section without that access', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, FULL_ACCESS, 'operator')
    await page.goto('./dashboard')
    await page.getByRole('button', { name: 'Open account menu' }).click()

    await expect(page.getByRole('menuitem', { name: 'Account settings' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Open advanced settings' })).toHaveCount(0)
  })

  test('is not offered to an administrator with read-only full access', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, FULL_ACCESS, 'operator', FULL_ACCESS)
    await page.goto('./dashboard')
    await page.getByRole('button', { name: 'Open account menu' }).click()

    await expect(page.getByRole('menuitem', { name: 'Account settings' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Open advanced settings' })).toHaveCount(0)
    expect(mockApi.callsTo('POST', `${REST_V2}/freepbx-sessions`)).toHaveLength(0)
  })
})
