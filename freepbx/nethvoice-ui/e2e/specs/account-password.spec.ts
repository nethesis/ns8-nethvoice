//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import {
  E2E_CREDENTIALS,
  expect,
  mockPermissions,
  REST_V2,
  SIGN_IN_PATH,
  test,
  v2,
  v2Error,
} from '../fixtures/mockApi'

const CHANGE_PATH = `${REST_V2}/me/password`
const CURRENT_PASSWORD = 'Current,pass1'
const NEW_PASSWORD = 'Brand,new2026'

test.describe('account, change password', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockPermissions(mockApi, ['users'], 'alice')
    mockApi
      .on('GET', `${REST_V2}/me/two-factor`, v2({ two_factor: { enabled: false } }))
      .on('GET', `${REST_V2}/me/password`, v2({ password: { manageable: true, reason: null } }))
      .on('PUT', CHANGE_PATH, v2())
  })

  const openDrawer = async (page: Page) => {
    await page.goto('./account')
    await page.getByRole('button', { name: 'Change password' }).click()
    return page.getByRole('dialog')
  }

  test('validates the form before calling the API', async ({ page, mockApi }) => {
    const drawer = await openDrawer(page)
    await expect(drawer.getByLabel('Current password', { exact: true })).toBeFocused()
    await expect(drawer.getByText('Minimum 8 characters')).toBeVisible()
    await expect(drawer.getByText('At least one special character (!@#$%…)')).toBeVisible()

    await drawer.getByRole('button', { name: 'Change', exact: true }).click()
    await expect(drawer.getByText('Enter the current password')).toBeVisible()
    await expect(drawer.getByText('Enter the new password')).toBeVisible()
    await expect(drawer.getByText('Confirm the new password')).toBeVisible()
    await expect(drawer.getByLabel('Current password', { exact: true })).toBeFocused()

    await drawer.getByLabel('Current password', { exact: true }).fill(CURRENT_PASSWORD)
    await drawer.getByLabel('New password', { exact: true }).fill('weak')
    await drawer.getByLabel('Confirm password', { exact: true }).fill('weak')
    await drawer.getByRole('button', { name: 'Change', exact: true }).click()
    await expect(drawer.getByText('Choose a password that meets all requirements')).toBeVisible()
    await expect(drawer.getByLabel('New password', { exact: true })).toBeFocused()

    await drawer.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD)
    await drawer.getByLabel('Confirm password', { exact: true }).fill('Brand,new2027')
    await drawer.getByRole('button', { name: 'Change', exact: true }).click()
    await expect(drawer.getByText('Passwords do not match')).toBeVisible()

    await drawer.getByLabel('New password', { exact: true }).fill(CURRENT_PASSWORD)
    await drawer.getByLabel('Confirm password', { exact: true }).fill(CURRENT_PASSWORD)
    await drawer.getByRole('button', { name: 'Change', exact: true }).click()
    await expect(
      drawer.getByText('New password must be different from current password'),
    ).toBeVisible()
    expect(mockApi.callsTo('PUT', CHANGE_PATH)).toHaveLength(0)
  })

  test('shows a wrong current password on its field and keeps the session', async ({
    page,
    mockApi,
  }) => {
    mockApi.on(
      'PUT',
      CHANGE_PATH,
      v2Error(400, 'validation_error', [
        { key: 'current_password', message: 'incorrect_password' },
      ]),
    )
    const drawer = await openDrawer(page)
    await drawer.getByLabel('Current password', { exact: true }).fill('Wrong,pass1')
    await drawer.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD)
    await drawer.getByLabel('Confirm password', { exact: true }).fill(NEW_PASSWORD)
    await drawer.getByRole('button', { name: 'Change', exact: true }).click()

    await expect(drawer.getByText('Current password is incorrect')).toBeVisible()
    await expect(drawer.getByLabel('Current password', { exact: true })).toBeFocused()
    await expect(page).toHaveURL(/\/nethvoice\/account$/)
    expect(mockApi.callsTo('DELETE', `${REST_V2}/sessions/current`)).toHaveLength(0)
  })

  test('shows a password refused by the account provider on the new password', async ({
    page,
    mockApi,
  }) => {
    mockApi.on(
      'PUT',
      CHANGE_PATH,
      v2Error(400, 'validation_error', [{ key: 'new_password', message: 'password_history' }]),
    )
    const drawer = await openDrawer(page)
    await drawer.getByLabel('Current password', { exact: true }).fill(CURRENT_PASSWORD)
    await drawer.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD)
    await drawer.getByLabel('Confirm password', { exact: true }).fill(NEW_PASSWORD)
    await drawer.getByRole('button', { name: 'Change', exact: true }).click()

    await expect(
      drawer.getByText('This password was used recently. Choose a different one.'),
    ).toBeVisible()
    await expect(drawer.getByLabel('New password', { exact: true })).toBeFocused()
  })

  test('changes the password and keeps the session', async ({ page, mockApi }) => {
    const drawer = await openDrawer(page)
    await drawer.getByLabel('Current password', { exact: true }).fill(CURRENT_PASSWORD)
    await drawer.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD)
    await drawer.getByLabel('Confirm password', { exact: true }).fill(NEW_PASSWORD)
    await drawer.getByRole('button', { name: 'Change', exact: true }).click()

    await expect(page.getByText('Password changed', { exact: true })).toBeVisible()
    await expect(page.getByText('Your password has been changed')).toBeVisible()
    await expect(page.getByLabel('New password', { exact: true })).toHaveCount(0)
    expect(mockApi.callsTo('PUT', CHANGE_PATH)[0].body).toEqual({
      current_password: CURRENT_PASSWORD,
      new_password: NEW_PASSWORD,
    })
    expect(mockApi.callsTo('POST', SIGN_IN_PATH)).toHaveLength(0)
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('secretkey') ?? '{}'))
    expect(stored).toEqual(E2E_CREDENTIALS)
    await expect(page).toHaveURL(/\/nethvoice\/account$/)
  })

  test('reports a failure inside the drawer', async ({ page, mockApi }) => {
    mockApi.on('PUT', CHANGE_PATH, v2Error(503, 'domain_unavailable'))
    const drawer = await openDrawer(page)
    await drawer.getByLabel('Current password', { exact: true }).fill(CURRENT_PASSWORD)
    await drawer.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD)
    await drawer.getByLabel('Confirm password', { exact: true }).fill(NEW_PASSWORD)
    await drawer.getByRole('button', { name: 'Change', exact: true }).click()

    await expect(drawer.getByText('Cannot change password')).toBeVisible()
    await expect(drawer.getByLabel('New password', { exact: true })).toHaveValue(NEW_PASSWORD)
  })

  test('explains why the password of an external account provider cannot change', async ({
    page,
    mockApi,
  }) => {
    mockApi.on(
      'GET',
      `${REST_V2}/me/password`,
      v2({ password: { manageable: false, reason: 'external' } }),
    )
    await page.goto('./account')

    await expect(page.getByTestId('password-change-disabled')).toContainText(
      'Password change is disabled',
    )
    await expect(page.getByRole('button', { name: 'Change password' })).toHaveCount(0)
    await expect(page.getByTestId('two-factor-status')).toHaveText('Disabled')
  })
})
