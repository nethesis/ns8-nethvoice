//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import {
  E2E_SIGN_IN_KEY,
  REST_V2,
  SETUP_PATH,
  expect,
  mockSignIn,
  test,
  v2,
} from '../fixtures/mockApi'
import type { Page } from '@playwright/test'

const LOCAL_ADMIN = { user: 'admin', hash: 'f'.repeat(40) }

const ME_PATH = `${REST_V2}/me`

const LOGOUT_PATH = `${REST_V2}/sessions/current`

const PROBE_PATH = '/freepbx/rest/configuration/wizard'

const INVALID_USER = {
  status: 403,
  json: { code: 403, message: 'Forbidden: invalid user', data: { type: 'forbidden' } },
}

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

    await expect(page).toHaveURL(/\/pbx\/login/)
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
    mockApi
      .on('GET', ME_PATH, INVALID_USER)
      .on('GET', SETUP_PATH, INVALID_USER)
      .on('GET', PROBE_PATH, { json: [{ step: 13, status: 'false' }] })

    await page.goto('./dashboard')

    await expect(page).toHaveURL(/\/pbx\/login\?redirect=\/dashboard$/)
    const notice = page.getByTestId('previous-interface-session')
    await expect(notice).toContainText('Signed in to the previous interface')
    await expect(notice).toContainText(
      "You are signed in to the previous interface as admin, which can't use this interface. Sign in with an account of the user domain, or go back to the previous interface. Signing in here replaces the session of the previous interface.",
    )
    await expect(notice.getByRole('link')).toHaveCount(0)
    await expect(notice.getByRole('button', { name: 'Go to the previous interface' })).toBeVisible()
    await expect(page.getByText('Session expired')).toHaveCount(0)
    expect(await storedCredentials(page)).toEqual(LOCAL_ADMIN)
    expect(mockApi.callsTo('DELETE', LOGOUT_PATH)).toHaveLength(0)
    expect(mockApi.callsTo('GET', PROBE_PATH).length).toBeGreaterThan(0)

    await page.reload()
    await expect(page.getByTestId('previous-interface-session')).toBeVisible()
    expect(await storedCredentials(page)).toEqual(LOCAL_ADMIN)
    expect(mockApi.callsTo('DELETE', LOGOUT_PATH)).toHaveLength(0)

    await page.route(/\/$/, (route) =>
      route.fulfill({ contentType: 'text/html', body: 'previous' }),
    )
    await page
      .getByTestId('previous-interface-session')
      .getByRole('button', { name: 'Go to the previous interface' })
      .click()
    await expect(page).toHaveURL(/:\d+\/$/)
  })

  test('replaces the session of the previous interface when a domain account signs in', async ({
    page,
    mockApi,
  }) => {
    await storeOnce(page, LOCAL_ADMIN)
    let local = true
    mockApi
      .on('GET', ME_PATH, () =>
        local
          ? INVALID_USER
          : v2({ me: { username: 'a.miller', permissions: ['superadmin'], read_only: [] } }),
      )
      .on('GET', SETUP_PATH, () =>
        local ? INVALID_USER : v2({ setup: { step: 13, in_progress: false } }),
      )
      .on('GET', PROBE_PATH, { json: [{ step: 13, status: 'false' }] })
    mockSignIn(mockApi, ['superadmin'], 'a.miller')
    mockApi.allowUnmockedCalls()

    await page.goto('./dashboard')
    await expect(page.getByTestId('previous-interface-session')).toBeVisible()

    local = false
    await page.getByRole('textbox', { name: 'Username' }).fill('a.miller')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page).toHaveURL(/\/pbx\/dashboard$/)
    expect(await storedCredentials(page)).toEqual({ user: 'a.miller', hash: E2E_SIGN_IN_KEY })
    expect(mockApi.callsTo('DELETE', LOGOUT_PATH)).toHaveLength(0)
  })

  test('explains that the access was removed while signed in', async ({ page, mockApi }) => {
    await storeOnce(page, { user: 'a.miller', hash: 'e'.repeat(40) })
    let revoked = false
    mockApi
      .on('GET', ME_PATH, () =>
        revoked
          ? INVALID_USER
          : v2({ me: { username: 'a.miller', permissions: ['users'], read_only: [] } }),
      )
      .on('GET', SETUP_PATH, () =>
        revoked ? INVALID_USER : v2({ setup: { step: 13, in_progress: false } }),
      )
      .on('GET', PROBE_PATH, { status: 403, json: { error: 'Forbidden: invalid user' } })
    mockApi.allowUnmockedCalls()

    await page.goto('./account/general')
    await expect(page.getByRole('heading', { name: 'Account settings', level: 1 })).toBeVisible()

    revoked = true
    await page.reload()

    await expect(page).toHaveURL(/\/pbx\/login/)
    await expect(page.getByText('Access removed')).toBeVisible()
    await expect(
      page.getByText('Your access to the administration was removed', { exact: false }),
    ).toBeVisible()
    await expect(page.getByText('Session expired')).toHaveCount(0)
    await expect.poll(() => storedCredentials(page)).toBeNull()
  })

  test('still reports the expired session of a domain administrator', async ({ page, mockApi }) => {
    await storeOnce(page, { user: 'a.miller', hash: 'e'.repeat(40) })
    const expired = {
      status: 401,
      json: {
        code: 401,
        message: 'session expired',
        data: { type: 'session_expired' },
      },
    }
    mockApi.on('GET', ME_PATH, expired).on('GET', SETUP_PATH, expired)

    await page.goto('./dashboard')

    await expect(page).toHaveURL(/\/pbx\/login/)
    await expect(page.getByText('Session expired')).toBeVisible()
    await expect(page.getByTestId('previous-interface-session')).toHaveCount(0)
    await expect.poll(() => storedCredentials(page)).toBeNull()
    await expect.poll(() => mockApi.callsTo('DELETE', LOGOUT_PATH).length).toBe(1)
  })
})
