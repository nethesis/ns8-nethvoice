//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { expect, mockPermissions, REST_V2, test } from '../fixtures/mockApi'
import { expectReadableDetails } from '../fixtures/readOnlyDetails'
import { DEFAULTS, mockStoredDefaults, TANCREDI } from './phones-data'

test.describe('physical phones: settings', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockApi.on('GET', `${TANCREDI}/defaults`, { json: DEFAULTS })
  })

  test('shows and saves the default phone configuration', async ({ page, mockApi }) => {
    mockStoredDefaults(mockApi)
    await page.goto('./phones/settings')

    await expect(page.getByRole('combobox', { name: 'Phone language' })).toHaveValue('Italiano')
    await expect(page.getByRole('combobox', { name: 'Tone region' })).toHaveValue('Italy')
    await expect(page.getByRole('radio', { name: 'Every day' })).toBeChecked()

    await page.getByRole('combobox', { name: 'Phone language' }).click()
    await page.getByRole('option', { name: 'English' }).click()
    await page.getByText('Only at startup').click()
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Default configuration saved')).toBeVisible()
    expect(mockApi.callsTo('PATCH', `${TANCREDI}/defaults`)[0].body).toEqual({
      language: 'en',
      tonezone: 'it',
      provisioning_freq: 'never',
    })
  })

  test('moves the focus to the first invalid field', async ({ page, mockApi }) => {
    mockStoredDefaults(mockApi, { ...DEFAULTS, language: '', tonezone: '' })
    await page.goto('./phones/settings')

    await page.getByText('Only at startup').click()
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Choose a language')).toBeVisible()
    await expect(page.getByText('Choose a tone region')).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Phone language' })).toBeFocused()
    expect(mockApi.callsTo('PATCH', `${TANCREDI}/defaults`)).toHaveLength(0)
  })

  test('keeps the settings and the unsaved changes when a refresh fails', async ({
    page,
    mockApi,
  }) => {
    await page.clock.install()
    await page.goto('./phones/settings')
    await page.getByText('Only at startup').click()
    await page.clock.pauseAt(Date.now() + 10_000)

    mockApi.on('GET', `${TANCREDI}/defaults`, { status: 500, json: { title: 'Down' } })
    const calls = mockApi.callsTo('GET', `${TANCREDI}/defaults`).length
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect
      .poll(() => mockApi.callsTo('GET', `${TANCREDI}/defaults`).length)
      .toBeGreaterThan(calls)

    await expect(page.getByText('Cannot retrieve phone settings')).toBeVisible()
    await expect(page.getByRole('radio', { name: 'Only at startup' })).toBeChecked()
    await expect(page.getByRole('button', { name: 'Save' })).toBeEnabled()

    mockApi.on('GET', `${TANCREDI}/defaults`, { json: DEFAULTS })
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(page.getByText('Cannot retrieve phone settings')).toHaveCount(0)
    await expect(page.getByRole('radio', { name: 'Only at startup' })).toBeChecked()
  })

  test('reveals the current passwords and changes the user password', async ({ page, mockApi }) => {
    mockStoredDefaults(mockApi)
    await page.goto('./phones/settings')

    const userPassword = page.getByLabel('Current user password')
    await expect(userPassword).toHaveAttribute('type', 'password')
    await expect(userPassword).toHaveValue('invented-user')

    await page.getByRole('button', { name: 'Change user password' }).click()
    const drawer = page.getByRole('dialog')
    await expect(drawer.getByText(/^Updating the password may affect .*CTI features$/)).toHaveCount(
      0,
    )
    await drawer.getByLabel('New password', { exact: true }).fill('Desk-phone-9')
    await drawer.getByLabel('Confirm password').fill('Desk-phone-9')
    await drawer.getByRole('button', { name: 'Change password', exact: true }).click()

    await expect(page.getByText('User password updated')).toBeVisible()
    expect(mockApi.callsTo('PATCH', `${TANCREDI}/defaults`)[0].body).toEqual({
      userpw: 'Desk-phone-9',
    })
    expect(mockApi.callsTo('PUT', `${REST_V2}/phones/admin-password`)).toHaveLength(0)
  })

  test('shows a save error next to the form', async ({ page, mockApi }) => {
    mockApi.on('PATCH', `${TANCREDI}/defaults`, {
      status: 500,
      json: { title: 'Cannot write defaults' },
    })
    await page.goto('./phones/settings')

    await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled()
    await page.getByText('Only at startup').click()
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Cannot save phone settings')).toBeVisible()
    await expect(
      page.getByText('The server could not complete the request (error 500). Try again later.'),
    ).toBeVisible()
    await expect(page.getByText(/Cannot write defaults/)).toHaveCount(0)
  })

  test('reports a save that the PBX did not store and keeps the changes', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('PATCH', `${TANCREDI}/defaults`, { status: 204 })
    await page.goto('./phones/settings')

    await page.getByText('Only at startup').click()
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Cannot save phone settings')).toBeVisible()
    await expect(page.getByText('The PBX did not save the changes. Try again.')).toBeVisible()
    await expect(page.getByText('Default configuration saved')).toHaveCount(0)
    await expect(page.getByRole('radio', { name: 'Only at startup' })).toBeChecked()
  })

  test('reports a password change that the PBX did not store', async ({ page, mockApi }) => {
    mockApi.on('PATCH', `${TANCREDI}/defaults`, { status: 204 })
    await page.goto('./phones/settings')

    await page.getByRole('button', { name: 'Change user password' }).click()
    const drawer = page.getByRole('dialog')
    await drawer.getByLabel('New password', { exact: true }).fill('Desk-phone-9')
    await drawer.getByLabel('Confirm password').fill('Desk-phone-9')
    await drawer.getByRole('button', { name: 'Change password', exact: true }).click()

    await expect(drawer.getByText('The PBX did not save the changes. Try again.')).toBeVisible()
    await expect(page.getByText('User password updated')).toHaveCount(0)
  })

  test('reports a load error and retries', async ({ page, mockApi }) => {
    mockApi.on('GET', `${TANCREDI}/defaults`, { status: 500, json: { title: 'Down' } })
    await page.goto('./phones/settings')

    await expect(page.getByText('Cannot retrieve phone settings')).toBeVisible()
    mockApi.on('GET', `${TANCREDI}/defaults`, { json: DEFAULTS })
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(page.getByRole('combobox', { name: 'Tone region' })).toHaveValue('Italy')
  })

  test('signs out when Tancredi rejects the credentials', async ({ page, mockApi }) => {
    mockApi.on('GET', `${TANCREDI}/defaults`, {
      status: 403,
      contentType: 'application/problem+json',
      json: {
        type: 'https://nethesis.github.io/tancredi/problems#forbidden',
        title: 'Access to resource is forbidden with current client privileges',
      },
    })
    await page.goto('./phones/settings')

    await expect(page).toHaveURL(/\/nethvoice\/login/)
  })

  test('shows the default configuration to a read-only administrator without changing it', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['phones'], 'viewer', ['phones'])
    mockApi.on('GET', `${TANCREDI}/defaults`, {
      json: { ...DEFAULTS, adminpw: undefined, userpw: undefined },
    })
    await page.goto('./phones/settings')

    await expect(page.getByTestId('read-only-notice')).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Phone language' })).toHaveValue('Italiano')
    await expect(page.getByRole('textbox', { name: 'Tone region' })).toHaveValue('Italy')
    await expect(page.getByRole('textbox', { name: 'Provisioning schedule' })).toHaveValue(
      'Every day',
    )
    await expectReadableDetails(page, page.locator('form'))
    await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Change admin password' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Change user password' })).toHaveCount(0)
    await expect(page.getByText('Current admin password')).toHaveCount(0)
  })
})
