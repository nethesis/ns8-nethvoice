//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { expect, mockPermissions, REST_V2, test, v2, v2Error } from '../fixtures/mockApi'
import { v2PbxLanguage } from './routes-data'
import { v2OutboundRoutes } from './trunks-data'

const LANGUAGES = `${REST_V2}/settings/language`
const DEFAULT_LANGUAGE = `${REST_V2}/settings/language`
const OUTBOUND_ROUTES = `${REST_V2}/outbound-routes`
const DEFAULT_OUTBOUND_ROUTES = `${REST_V2}/outbound-routes/defaults`

test.describe('settings', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockApi
      .on('GET', LANGUAGES, v2PbxLanguage({ it: { default: false }, en: { default: true } }))
      .on('PUT', DEFAULT_LANGUAGE, (request) => v2(request.body))
      .on(
        'GET',
        OUTBOUND_ROUTES,
        v2OutboundRoutes([
          { route_id: 1, name: 'national_it', trunks: [] },
          { route_id: 2, name: 'mobile_it', trunks: [] },
        ]),
      )
  })

  test('opens from the side menu of the superadmin and saves the PBX language', async ({
    page,
    mockApi,
  }) => {
    await page.goto('./settings')
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible()
    const menuLink = page.getByRole('navigation').getByRole('link', { name: 'Settings' })
    await expect(menuLink).toHaveAttribute('aria-current', 'page')
    await expect(
      page.getByText('General settings of the PBX, which apply to the whole system.'),
    ).toBeVisible()

    const language = page.getByRole('combobox', { name: 'Language' })
    await expect(language).toHaveValue('English')
    await language.click()
    await page.getByRole('option', { name: 'Italiano' }).click()
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(
      page.getByTestId('toast-notifications').getByText('PBX language saved'),
    ).toBeVisible()
    expect(mockApi.callsTo('PUT', DEFAULT_LANGUAGE).map((call) => call.body)).toEqual([
      { language: 'it' },
    ])
    await expect.poll(() => mockApi.callsTo('GET', LANGUAGES).length).toBeGreaterThan(1)
  })

  test('enables Save only when the language changes', async ({ page, mockApi }) => {
    await page.goto('./settings')

    const language = page.getByRole('combobox', { name: 'Language' })
    const save = page.getByRole('button', { name: 'Save' })
    await expect(language).toHaveValue('English')
    await expect(save).toBeDisabled()

    await language.click()
    await page.getByRole('option', { name: 'Italiano' }).click()
    await expect(save).toBeEnabled()

    await language.click()
    await page.getByRole('option', { name: 'English' }).click()
    await expect(save).toBeDisabled()
    expect(mockApi.callsTo('PUT', DEFAULT_LANGUAGE)).toHaveLength(0)
  })

  test('reports a save error above the Save button', async ({ page, mockApi }) => {
    mockApi.on('PUT', DEFAULT_LANGUAGE, v2Error(500, 'internal_error'))
    await page.goto('./settings')

    await page.getByRole('combobox', { name: 'Language' }).click()
    await page.getByRole('option', { name: 'Italiano' }).click()
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Cannot save PBX language')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  test('reports a load error, retries and keeps the language when a refresh fails', async ({
    page,
    mockApi,
  }) => {
    let fail = true

    mockApi.on('GET', LANGUAGES, () =>
      fail
        ? v2Error(500, 'internal_error')
        : v2PbxLanguage({ it: { default: true }, en: { default: false } }),
    )
    await page.goto('./settings')

    await expect(page.getByText('Cannot retrieve PBX language')).toBeVisible()
    await expect(page.getByTestId('pbx-country')).toContainText('Italy')

    fail = false
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(page.getByRole('combobox', { name: 'Language' })).toHaveValue('Italiano')
    await expect(page.getByText('Cannot retrieve PBX language')).toHaveCount(0)

    fail = true
    await page.clock.install()
    await page.clock.runFor(60_000)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

    await expect(page.getByText('Cannot retrieve PBX language')).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Language' })).toHaveValue('Italiano')
  })

  test('shows the country of the outbound routes as read-only', async ({ page, mockApi }) => {
    await page.goto('./settings')

    await expect(page.getByRole('heading', { name: 'PBX country' })).toBeVisible()
    await expect(page.getByTestId('pbx-country')).toContainText('Italy')
    await expect(
      page.getByText(
        'Country used to generate the default outbound routes. It is chosen when they are created and cannot be changed afterwards, so the existing routes stay as they are.',
      ),
    ).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Country' })).toHaveCount(0)
    await expect(page.getByRole('combobox')).toHaveCount(1)

    await page.getByRole('combobox', { name: 'Language' }).click()
    await page.getByRole('option', { name: 'Italiano' }).click()
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(
      page.getByTestId('toast-notifications').getByText('PBX language saved'),
    ).toBeVisible()
    expect(mockApi.callsTo('POST', DEFAULT_OUTBOUND_ROUTES)).toHaveLength(0)
  })

  test('says the country is not set when there are no default outbound routes', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('GET', OUTBOUND_ROUTES, v2OutboundRoutes([]))
    await page.goto('./settings')

    await expect(page.getByTestId('pbx-country')).toContainText('Not set')
    await expect(
      page.getByText(
        'There are no default outbound routes yet. Choose the country when you create them in Routes.',
      ),
    ).toBeVisible()
  })

  test('reports a country load error and retries', async ({ page, mockApi }) => {
    let fail = true

    mockApi.on('GET', OUTBOUND_ROUTES, () =>
      fail
        ? v2Error(500, 'internal_error')
        : v2OutboundRoutes([{ route_id: 1, name: 'national_de', trunks: [] }]),
    )
    await page.goto('./settings')

    await expect(page.getByText('Cannot retrieve PBX country')).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Language' })).toHaveValue('English')

    fail = false
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(page.getByTestId('pbx-country')).toContainText('Germany')
  })

  test('opens the advanced settings in a new tab', async ({ page, context }) => {
    await context.route('**/freepbx/admin/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<html></html>' }),
    )
    await page.goto('./settings')

    const link = page.getByRole('link', { name: 'Advanced settings (opens in a new tab)' })
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', /noopener/)
    await link.focus()
    await expect(link).toBeFocused()
    const popupPromise = page.waitForEvent('popup')
    await link.click()
    const popup = await popupPromise

    expect(new URL(popup.url()).pathname).toBe('/freepbx/admin/')
  })

  test('leads the old settings addresses to the settings', async ({ page }) => {
    await page.goto('./settings/general')

    await expect(page).toHaveURL(/\/nethvoice\/settings$/)
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible()
  })
})

test.describe('settings, administrators who are not superadmin', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockApi.allowUnmockedCalls()
  })

  for (const [kind, readOnly] of [
    ['limited', []],
    ['read-only', ['routes', 'trunks']],
  ] as const) {
    test(`hides the settings from a ${kind} administrator and redirects away`, async ({
      page,
      mockApi,
    }) => {
      mockPermissions(mockApi, ['routes', 'trunks'], 'operator', [...readOnly])
      await page.goto('./trunks')

      const menu = page.getByRole('navigation')
      await expect(menu.getByRole('link', { name: 'Trunks', exact: true })).toBeVisible()
      await expect(menu.getByRole('link', { name: 'Settings', exact: true })).toHaveCount(0)

      for (const path of ['./settings', './settings/general']) {
        await page.goto(path)
        await expect(page).toHaveURL(/\/nethvoice\/trunks/)
      }
      await expect(
        page.getByTestId('toast-notifications').getByText('Section not available').first(),
      ).toBeVisible()
      expect(mockApi.callsTo('GET', LANGUAGES)).toHaveLength(0)
      expect(mockApi.callsTo('PUT', DEFAULT_LANGUAGE)).toHaveLength(0)
    })
  }
})
