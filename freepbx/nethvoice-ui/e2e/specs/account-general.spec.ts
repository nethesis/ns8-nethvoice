//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { E2E_CREDENTIALS, expect, mockPermissions, test } from '../fixtures/mockApi'

const REST = '/freepbx/rest'

const readLocale = (user: string) =>
  JSON.parse(localStorage.getItem(`preferences-${user}`) ?? '{}').locale ?? null

test.describe('account, general', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockApi
      .on('GET', `${REST}/me/2fa`, { json: { enabled: false } })
      .on('GET', `${REST}/me/password`, { json: { manageable: true, reason: null } })
  })

  test('shows the interface language first and applies a new one at once', async ({ page }) => {
    await page.goto('./account')

    const headings = page.getByRole('main').getByRole('heading', { level: 4 })
    await expect(headings).toHaveText([
      'User interface language',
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

  test('offers the language to an administrator with one section', async ({ page, mockApi }) => {
    mockPermissions(mockApi, ['users'], 'alice')
    await page.goto('./account')

    await expect(page.getByRole('heading', { name: 'User interface language' })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Language/ })).toContainText('English')
  })
})

test.describe('account menu, advanced settings', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockApi.allowUnmockedCalls()
  })

  test('opens the advanced settings in a new tab for the superadmin', async ({ page, context }) => {
    await context.route('**/freepbx/admin/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<html></html>' }),
    )
    await page.goto('./dashboard')
    await page.getByRole('button', { name: 'Open account menu' }).click()

    const popupPromise = page.waitForEvent('popup')
    await page.getByRole('menuitem', { name: 'Advanced settings' }).click()
    const popup = await popupPromise

    expect(new URL(popup.url()).pathname).toBe('/freepbx/admin/')
  })

  test('is not offered to an administrator with every section', async ({ page, mockApi }) => {
    mockPermissions(
      mockApi,
      ['dashboard', 'users', 'trunks', 'routes', 'phones', 'integrations'],
      'operator',
    )
    await page.goto('./dashboard')
    await page.getByRole('button', { name: 'Open account menu' }).click()

    await expect(page.getByRole('menuitem', { name: 'Account settings' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Advanced settings' })).toHaveCount(0)
  })
})
