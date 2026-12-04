//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { E2E_SIGN_IN_KEY, expect, SIGN_IN_PATH, test } from '../fixtures/mockApi'
import type { Page } from '@playwright/test'

const signInWithPassword = async (page: Page) => {
  await page.goto('./login')
  await page.getByRole('textbox', { name: 'Username' }).fill('a.miller')
  await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
}

test.describe('login with two-factor authentication', () => {
  test('asks for the verification code after the password and signs in with it', async ({
    page,
    mockApi,
  }) => {
    mockApi.allowUnmockedCalls()
    mockApi.on('POST', SIGN_IN_PATH, (request) => {
      const body = request.body as { otp?: string }

      if (!body.otp) {
        return {
          status: 401,
          json: { code: 'otp_required', message: 'Enter the verification code' },
        }
      }
      return {
        json: {
          user: 'a.miller',
          secretkey: E2E_SIGN_IN_KEY,
          permissions: ['superadmin'],
          source: 'domain',
        },
      }
    })

    await signInWithPassword(page)

    const code = page.getByRole('textbox', { name: 'Verification code' })
    await expect(code).toBeFocused()
    await expect(page.getByRole('textbox', { name: 'Password' })).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)

    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByText('Enter the verification code')).toBeVisible()
    expect(mockApi.callsTo('POST', SIGN_IN_PATH)).toHaveLength(1)

    await code.fill(' 123456 ')
    await page.keyboard.press('Enter')

    await expect(page).toHaveURL(/\/nethvoice\/dashboard$/)
    expect(mockApi.callsTo('POST', SIGN_IN_PATH)[1].body).toEqual({
      username: 'a.miller',
      password: 'correct-password',
      otp: '123456',
    })
  })

  test('shows a wrong code and lets the administrator try again', async ({ page, mockApi }) => {
    mockApi.on('POST', SIGN_IN_PATH, (request) =>
      (request.body as { otp?: string }).otp
        ? { status: 401, json: { code: 'invalid_otp', message: 'Invalid verification code' } }
        : { status: 401, json: { code: 'otp_required', message: 'Enter the verification code' } },
    )

    await signInWithPassword(page)
    const code = page.getByRole('textbox', { name: 'Verification code' })
    await code.fill('000000')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(
      page.getByText('The verification code is not correct or has expired.'),
    ).toBeVisible()
    await expect(code).toHaveValue('')
    await expect(code).toBeFocused()
    await expect(page).toHaveURL(/\/nethvoice\/login$/)
  })

  test('reports the lockout after too many wrong codes', async ({ page, mockApi }) => {
    mockApi.on('POST', SIGN_IN_PATH, (request) =>
      (request.body as { otp?: string }).otp
        ? {
            status: 429,
            headers: { 'Retry-After': '900' },
            json: { code: 'too_many_attempts', message: 'Too many failed attempts' },
          }
        : { status: 401, json: { code: 'otp_required', message: 'Enter the verification code' } },
    )

    await signInWithPassword(page)
    await page.getByRole('textbox', { name: 'Verification code' }).fill('000000')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page.getByText('Too many failed attempts')).toBeVisible()
    await expect(page.getByText('Try again in 15 minutes.')).toBeVisible()
  })

  test('goes back to the password with Back', async ({ page, mockApi }) => {
    mockApi.on('POST', SIGN_IN_PATH, {
      status: 401,
      json: { code: 'otp_required', message: 'Enter the verification code' },
    })

    await signInWithPassword(page)
    await page.getByRole('button', { name: 'Back' }).click()

    const password = page.getByRole('textbox', { name: 'Password' })
    await expect(password).toBeFocused()
    await expect(password).toHaveValue('')
    await expect(page.getByRole('textbox', { name: 'Username' })).toHaveValue('a.miller')
    await expect(page.getByRole('textbox', { name: 'Verification code' })).toHaveCount(0)
  })

  test('explains that two-factor authentication cannot be checked', async ({ page, mockApi }) => {
    mockApi.on('POST', SIGN_IN_PATH, {
      status: 503,
      json: {
        code: 'two_factor_unavailable',
        message: 'Two-factor authentication is not reachable',
      },
    })

    await signInWithPassword(page)

    await expect(
      page.getByText(
        'Two-factor authentication cannot be checked now. Try again in a few minutes.',
      ),
    ).toBeVisible()
  })
})
