//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import { expect, mockPermissions, REST_V2, test, v2, v2Error, v2Invalid } from '../fixtures/mockApi'

const LIMITS_PATH = `${REST_V2}/text-to-speech/limits`

const limits = (monthly: number | null, user: number | null, characters: number) =>
  v2({
    limits: { monthly_characters: monthly, user_monthly_characters: user },
    usage: { month: '2026-12', characters },
  })

const pbxField = (page: Page) => page.getByRole('textbox', { name: 'Monthly limit of the PBX' })
const userField = (page: Page) => page.getByRole('textbox', { name: 'Monthly limit per user' })
const toasts = (page: Page) => page.getByTestId('toast-notifications')

test.describe('integrations: AI', () => {
  test.beforeEach(async ({ signedIn }) => {
    void signedIn
  })

  test('shows the usage of the month and the limits', async ({ page, mockApi }) => {
    mockApi.on('GET', LIMITS_PATH, limits(50000, 5000, 12345))
    await page.goto('./integrations/ai')

    await expect(page.getByRole('heading', { name: 'Text to speech' })).toBeVisible()
    await expect(page.getByText('12,345 of 50,000 characters generated')).toBeVisible()
    await expect(page.getByRole('progressbar')).toBeVisible()
    await expect(pbxField(page)).toHaveValue('50000')
    await expect(userField(page)).toHaveValue('5000')
    await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  test('shows no progress without a limit of the PBX', async ({ page, mockApi }) => {
    mockApi.on('GET', LIMITS_PATH, limits(null, null, 0))
    await page.goto('./integrations/ai')

    await expect(page.getByText('0 characters generated')).toBeVisible()
    await expect(page.getByRole('progressbar')).toHaveCount(0)
    await expect(pbxField(page)).toHaveValue('')
    await expect(page.getByText('Leave empty for no limit, the default.').first()).toBeVisible()
  })

  test('saves the limits, empty as no limit', async ({ page, mockApi }) => {
    mockApi.on('GET', LIMITS_PATH, limits(50000, 5000, 0)).on('PUT', LIMITS_PATH, () => {
      // the next read returns the saved limits
      mockApi.on('GET', LIMITS_PATH, limits(null, 2000, 0))
      return v2()
    })
    await page.goto('./integrations/ai')

    await pbxField(page).fill('')
    await userField(page).fill('2.000')
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(toasts(page).getByText('Limits updated')).toBeVisible()
    const [update] = mockApi.callsTo('PUT', LIMITS_PATH)
    expect(update.body).toEqual({ monthly_characters: null, user_monthly_characters: 2000 })
    await expect(userField(page)).toHaveValue('2000')
    await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  test('shows the error of a failed save', async ({ page, mockApi }) => {
    mockApi
      .on('GET', LIMITS_PATH, limits(null, null, 0))
      .on('PUT', LIMITS_PATH, v2Error(503, 'service_unavailable'))
    await page.goto('./integrations/ai')

    await userField(page).fill('500')
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Cannot save the limits of text to speech')).toBeVisible()
    // back to the saved limits, the error no longer applies
    await userField(page).fill('')
    await expect(page.getByText('Cannot save the limits of text to speech')).toHaveCount(0)
  })

  test('validates the limits before saving', async ({ page, mockApi }) => {
    mockApi.on('GET', LIMITS_PATH, limits(null, null, 0)).on('PUT', LIMITS_PATH, v2())
    await page.goto('./integrations/ai')

    await pbxField(page).fill('12.5')
    await userField(page).fill('0')
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Enter a whole number of characters')).toBeVisible()
    await expect(page.getByText('Enter a number from 1 to 100,000,000')).toBeVisible()
    await expect(pbxField(page)).toBeFocused()
    expect(mockApi.callsTo('PUT', LIMITS_PATH)).toHaveLength(0)
  })

  test('shows the field errors of the server', async ({ page, mockApi }) => {
    mockApi
      .on('GET', LIMITS_PATH, limits(null, null, 0))
      .on(
        'PUT',
        LIMITS_PATH,
        v2Invalid([{ key: 'user_monthly_characters', message: 'out_of_range' }]),
      )
    await page.goto('./integrations/ai')

    await userField(page).fill('500')
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Enter a number from 1 to 100,000,000')).toBeVisible()
  })

  test('shows the limits read-only', async ({ page, mockApi }) => {
    mockPermissions(mockApi, ['integrations'], 'viewer', ['integrations'])
    mockApi.on('GET', LIMITS_PATH, limits(50000, null, 100))
    await page.goto('./integrations/ai')

    await expect(pbxField(page)).toHaveValue('50,000')
    await expect(userField(page)).toHaveValue('No limit')
    await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0)
  })
})
