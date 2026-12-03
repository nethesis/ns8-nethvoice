//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { E2E_SIGN_IN_KEY, expect, mockSignIn, test } from '../fixtures/mockApi'
import type { Page } from '@playwright/test'

const LOCAL_ADMIN = { user: 'admin', hash: 'f'.repeat(40) }

const storeOnce = async (page: Page, credentials: { user: string; hash: string }) => {
  await page.addInitScript((stored) => {
    if (!sessionStorage.getItem('e2e-seeded')) {
      sessionStorage.setItem('e2e-seeded', 'true')
      localStorage.setItem('secretkey', JSON.stringify(stored))
    }
  }, credentials)
}

const storedCredentials = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('secretkey') ?? 'null'))

test.describe('login next to the previous interface', () => {
  test('does not talk about an expired session on the first visit', async ({ page, mockApi }) => {
    await page.goto('./')

    await expect(page).toHaveURL(/\/nethvoice\/login/)
    await expect(page.getByRole('heading', { name: 'PBX administration', level: 1 })).toBeVisible()
    await expect(page.getByText('Session expired')).toHaveCount(0)
    await expect(page.getByTestId('previous-interface-session')).toHaveCount(0)
    expect(mockApi.calls).toEqual([])
  })

  test('keeps the session of the local admin of the previous interface', async ({
    page,
    mockApi,
  }) => {
    await storeOnce(page, LOCAL_ADMIN)
    mockApi.on('GET', '/freepbx/rest/me', {
      status: 403,
      json: { error: 'Forbidden: invalid user' },
    })

    await page.goto('./dashboard')

    await expect(page).toHaveURL(/\/nethvoice\/login\?redirect=\/dashboard$/)
    const notice = page.getByTestId('previous-interface-session')
    await expect(notice).toContainText('Signed in to the previous interface')
    await expect(notice).toContainText(
      "You are signed in to the previous interface as admin, which can't use this interface. Sign in with an account of the user domain, or go back to the previous interface. Signing in here replaces the session of the previous interface.",
    )
    await expect(
      notice.getByRole('link', { name: 'Go to the previous interface' }),
    ).toHaveAttribute('href', '/')
    await expect(page.getByText('Session expired')).toHaveCount(0)
    expect(await storedCredentials(page)).toEqual(LOCAL_ADMIN)
    expect(mockApi.callsTo('GET', '/freepbx/rest/logout')).toHaveLength(0)
    expect(mockApi.callsTo('GET', '/freepbx/rest/configuration/wizard').length).toBeGreaterThan(0)

    await page.reload()
    await expect(page.getByTestId('previous-interface-session')).toBeVisible()
    expect(await storedCredentials(page)).toEqual(LOCAL_ADMIN)
    expect(mockApi.callsTo('GET', '/freepbx/rest/logout')).toHaveLength(0)
  })

  test('replaces the session of the previous interface when a domain account signs in', async ({
    page,
    mockApi,
  }) => {
    await storeOnce(page, LOCAL_ADMIN)
    let local = true
    mockApi.on('GET', '/freepbx/rest/me', () =>
      local
        ? { status: 403, json: { error: 'Forbidden: invalid user' } }
        : { json: { username: 'a.miller', permissions: ['superadmin'], read_only: [] } },
    )
    mockSignIn(mockApi, ['superadmin'], 'domain', 'a.miller')
    mockApi.allowUnmockedCalls()

    await page.goto('./dashboard')
    await expect(page.getByTestId('previous-interface-session')).toBeVisible()

    local = false
    await page.getByRole('textbox', { name: 'Username' }).fill('a.miller')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page).toHaveURL(/\/nethvoice\/dashboard$/)
    expect(await storedCredentials(page)).toEqual({ user: 'a.miller', hash: E2E_SIGN_IN_KEY })
    expect(mockApi.callsTo('GET', '/freepbx/rest/logout')).toHaveLength(0)
  })

  test('still reports the expired session of a domain administrator', async ({ page, mockApi }) => {
    await storeOnce(page, { user: 'a.miller', hash: 'e'.repeat(40) })
    const expired = {
      status: 401,
      json: { error: 'Unauthorized: session expired', code: 'session_expired' },
    }
    mockApi
      .on('GET', '/freepbx/rest/me', expired)
      .on('GET', '/freepbx/rest/configuration/wizard', expired)

    await page.goto('./dashboard')

    await expect(page).toHaveURL(/\/nethvoice\/login/)
    await expect(page.getByText('Session expired')).toBeVisible()
    await expect(page.getByTestId('previous-interface-session')).toHaveCount(0)
    await expect.poll(() => storedCredentials(page)).toBeNull()
    await expect.poll(() => mockApi.callsTo('GET', '/freepbx/rest/logout').length).toBe(1)
  })
})
