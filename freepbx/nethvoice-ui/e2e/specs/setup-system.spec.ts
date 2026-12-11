//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import {
  expect,
  mockWizardState,
  REST_V2,
  SETUP_COUNTRY_PATH,
  SETUP_PATH,
  test,
  type MockApi,
  type MockResponse,
  v2,
  v2Error,
} from '../fixtures/mockApi'
import { v2OutboundRouteTemplates, v2PbxLanguage } from './routes-data'
import { v2OutboundRoutes, v2Trunks, VOIP_TRUNK } from './trunks-data'

const WIZARD_PATH = SETUP_PATH

const LANGUAGE_PATH = `${REST_V2}/settings/language`

const LANGUAGES = { it: { default: false }, en: { default: true } }

const failFirstReadAfterSave = (
  mockApi: MockApi,
  readPath: string,
  savePath: string,
  read: () => MockResponse,
) => {
  let saves = 0

  return mockApi.on('GET', readPath, () => {
    const current = mockApi.callsTo('PUT', savePath).length

    if (current > saves) {
      saves = current
      return v2Error(500, 'internal_error', [], 'busy')
    }
    return read()
  })
}

const failFirstWizardReadAfterSave = (mockApi: MockApi) =>
  failFirstReadAfterSave(mockApi, WIZARD_PATH, WIZARD_PATH, () => {
    const saved = mockApi.callsTo('PUT', WIZARD_PATH).at(-1)?.body as { step: number } | undefined
    return v2({ setup: { step: saved?.step ?? null, in_progress: true } })
  })

test.describe('setup wizard: welcome and system settings', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockWizardState(mockApi, null)
    mockApi
      .on('GET', `${REST_V2}/settings/language`, v2PbxLanguage(LANGUAGES))
      .on(
        'GET',
        `${REST_V2}/outbound-routes/templates`,
        v2OutboundRouteTemplates(['it', 'en', 'de', 'es', 'fr']),
      )
      .on('GET', `${REST_V2}/outbound-routes`, v2OutboundRoutes([]))
      .on('PUT', LANGUAGE_PATH, (request) => v2(request.body))
  })

  test('welcome page starts the wizard at the first step', async ({ page, mockApi }) => {
    await page.goto('./setup')

    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Welcome to NethVoice setup wizard',
    )
    for (const topic of [
      'PBX settings',
      'Extensions',
      'Physical and VoIP trunks',
      'Call routing',
    ]) {
      await expect(page.getByRole('heading', { name: topic, level: 2 })).toBeVisible()
    }

    await page.getByRole('button', { name: 'Start setup' }).click()

    await expect(page).toHaveURL(/\/pbx\/setup\/system$/)
    expect(mockApi.callsTo('PUT', SETUP_PATH)[0].body).toEqual({
      step: 0,
    })
  })

  test('welcome page starts the wizard when only reading the progress again fails', async ({
    page,
    mockApi,
  }) => {
    failFirstWizardReadAfterSave(mockApi)

    await page.goto('./setup')
    await page.getByRole('button', { name: 'Start setup' }).click()

    await expect(page).toHaveURL(/\/pbx\/setup\/system$/)
    await expect(page.getByText('Cannot save the setup progress')).toHaveCount(0)
  })

  test('welcome page links the documentation in a new tab', async ({ page }) => {
    await page.goto('./setup')

    const help = page.getByRole('link', { name: 'Need help? (opens in a new tab)' })
    await expect(help).toHaveAttribute('target', '_blank')
    await expect(help).toHaveAttribute('rel', /noopener/)
  })

  test('welcome page shows the titles in sentence case and Sign out under Need help', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('./setup')

    const title = page.getByRole('heading', { level: 1 })
    await expect(title).toHaveCSS('font-size', '24px')
    const topic = page.getByRole('heading', { name: 'PBX settings', level: 2 })
    await expect(topic).toHaveCSS('font-size', '16px')
    await expect(topic).toHaveCSS('font-weight', '500')
    await expect(topic).toHaveCSS('text-transform', 'none')

    const sidebar = page.getByRole('complementary')
    const help = sidebar.getByRole('link', { name: 'Need help? (opens in a new tab)' })
    const signOut = sidebar.getByRole('button', { name: 'Sign out' })
    const helpBox = await help.boundingBox()
    const signOutBox = await signOut.boundingBox()
    expect(signOutBox!.y).toBeGreaterThan(helpBox!.y + helpBox!.height)
    expect(
      Math.abs(signOutBox!.x + signOutBox!.width / 2 - (helpBox!.x + helpBox!.width / 2)),
    ).toBeLessThanOrEqual(1)

    await expect(sidebar.locator('xpath=../..')).toHaveCSS('border-radius', '16px')
  })

  test('shows the step label under the current step of the progress bar', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('./setup/system')

    const bar = await page.getByRole('progressbar', { name: 'Setup progress' }).boundingBox()
    const label = await page.getByText('Step 1/6', { exact: true }).boundingBox()
    expect(Math.abs(label!.x + label!.width / 2 - (bar!.x + bar!.width / 12))).toBeLessThanOrEqual(
      1,
    )
    expect(label!.y).toBeGreaterThan(bar!.y + bar!.height)
  })

  test('explains what the country and the language are used for', async ({ page }) => {
    await page.goto('./setup/system')

    await expect(page.getByRole('heading', { name: 'System settings', level: 1 })).toBeVisible()
    await expect(
      page.getByText(
        'Configure the core system settings of your PBX. These settings are used across the system.',
      ),
    ).toBeVisible()
    await expect(page.getByText('Used to generate the default outbound routes.')).toBeVisible()
    await expect(
      page.getByText('Language of the system prompts and automated voice messages.'),
    ).toBeVisible()
  })

  test('welcome page stays put and reports the error when the wizard cannot start', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('PUT', SETUP_PATH, v2Error(500, 'internal_error'))

    await page.goto('./setup')
    await page.getByRole('button', { name: 'Start setup' }).click()

    await expect(page.getByRole('main').getByText('Cannot save the setup progress')).toBeVisible()
    await expect(page.getByTestId('toast-notifications')).not.toContainText('Cannot save')
    await expect(page).toHaveURL(/\/pbx\/setup$/)
  })

  test('shows the PBX time zone and its current time above the country', async ({ page }) => {
    await page.route('**/pbx/config.json', (route) =>
      route.fulfill({ json: { TIMEZONE: 'Europe/Rome' } }),
    )
    await page.clock.install({ time: new Date('2026-12-01T12:00:30Z') })

    await page.goto('./setup/system')

    const timeZone = page.getByTestId('setup-pbx-time-zone')
    await expect(timeZone.getByRole('term')).toHaveText(['PBX time zone', 'Current time'])
    await expect(timeZone.getByRole('definition')).toHaveText([
      'Europe/Rome',
      /^Dec 1, 2026, 1:00\sPM$/,
    ])
    await expect(
      timeZone.getByText(
        'To change the time zone, edit the settings of the NethVoice application in NethServer 8.',
      ),
    ).toBeVisible()
    await expect(timeZone.getByRole('textbox')).toHaveCount(0)
    await expect(timeZone.getByRole('combobox')).toHaveCount(0)

    const country = await page.getByRole('combobox', { name: 'PBX country' }).boundingBox()
    const zone = await timeZone.boundingBox()
    expect(zone!.y + zone!.height).toBeLessThan(country!.y)

    await page.clock.runFor(60_000)
    await expect(timeZone.getByRole('definition').nth(1)).toHaveText(/^Dec 1, 2026, 1:01\sPM$/)
  })

  test('breaks a long time zone only between its parts', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.route('**/pbx/config.json', (route) =>
      route.fulfill({ json: { TIMEZONE: 'America/Argentina/ComodRivadavia' } }),
    )

    await page.goto('./setup/system')

    const zone = page.getByTestId('setup-pbx-time-zone').getByRole('definition').first()
    await expect(zone).toHaveText('America/Argentina/ComodRivadavia')
    const lines = await zone.evaluate((element) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      const counts: number[] = []
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue
        const range = document.createRange()
        range.selectNodeContents(node)
        counts.push(new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size)
      }
      return { counts, height: element.getBoundingClientRect().height }
    })
    expect(lines.counts.every((count) => count === 1)).toBe(true)
    expect(lines.height).toBeGreaterThan(24)
  })

  test('says when the PBX time zone is not known', async ({ page }) => {
    await page.route('**/pbx/config.json', (route) => route.fulfill({ json: {} }))

    await page.goto('./setup/system')

    await expect(page.getByTestId('setup-pbx-time-zone').getByRole('definition')).toHaveText([
      'Not available',
      'Not available',
    ])
    await expect(page.getByRole('combobox', { name: 'PBX country' })).toHaveValue('United Kingdom')
  })

  test('filters the countries from scratch when typing after a click on the field', async ({
    page,
  }) => {
    await page.goto('./setup/system')
    const country = page.getByRole('combobox', { name: 'PBX country' })
    await expect(country).toHaveValue('United Kingdom')

    await country.click()
    await page.keyboard.type('Ita')

    await expect(country).toHaveValue('Ita')
    await expect(page.getByRole('option')).toHaveText(['Italy'])
    await page.getByRole('option', { name: 'Italy' }).click()
    await expect(country).toHaveValue('Italy')

    await page.getByRole('combobox', { name: 'PBX language' }).click()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.type('Ger')
    await expect(country).toHaveValue('Ger')
  })

  test('names the languages in the language of the interface, as the summary does', async ({
    page,
  }) => {
    await page.goto('./setup/system')

    await page.getByRole('combobox', { name: 'PBX language' }).click()
    await expect(page.getByRole('option', { name: 'Italian' })).toBeVisible()
    await expect(page.getByRole('option', { name: 'Italiano' })).toHaveCount(0)
  })

  test('preselects the country saved on the server over this browser and the routes', async ({
    page,
    mockApi,
  }) => {
    mockWizardState(mockApi, 0, true, 'de')
    mockApi.on(
      'GET',
      `${REST_V2}/outbound-routes`,
      v2OutboundRoutes([{ route_id: 1, name: 'national_it', trunks: [] }]),
    )
    await page.addInitScript(() => localStorage.setItem('nethvoiceSetupCountry', 'fr'))

    await page.goto('./setup/system')

    await expect(page.getByRole('combobox', { name: 'PBX country' })).toHaveValue('Germany')
  })

  test('preselects the PBX language and the matching country', async ({ page }) => {
    await page.goto('./setup/system')

    await expect(page.getByRole('heading', { name: 'System settings' })).toBeVisible()
    await expect(page.getByText('Step 1/6')).toBeVisible()
    await expect(page.getByRole('progressbar', { name: 'Setup progress' })).toHaveAttribute(
      'aria-valuenow',
      '1',
    )
    await expect(page.getByRole('combobox', { name: 'PBX country' })).toHaveValue('United Kingdom')
    await expect(page.getByRole('combobox', { name: 'PBX language' })).toHaveValue('English')
  })

  test('preselects the country of the PBX time zone over the PBX language', async ({ page }) => {
    await page.route('**/pbx/config.json', (route) =>
      route.fulfill({ json: { TIMEZONE: 'Europe/Rome' } }),
    )

    await page.goto('./setup/system')

    await expect(page.getByRole('combobox', { name: 'PBX country' })).toHaveValue('Italy')
    await expect(page.getByRole('combobox', { name: 'PBX language' })).toHaveValue('English')
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('nethvoiceSetupCountry')))
      .toBe('it')
  })

  test('waits for the PBX time zone before preselecting the country', async ({ page }) => {
    let releaseConfig = () => {}
    const configHeld = new Promise<void>((resolve) => {
      releaseConfig = resolve
    })
    await page.route('**/pbx/config.json', async (route) => {
      await configHeld
      await route.fulfill({ json: { TIMEZONE: 'Europe/Rome' } })
    })
    const settingsLoaded = Promise.all([
      page.waitForResponse('**/freepbx/rest/v2/settings/language'),
      page.waitForResponse('**/freepbx/rest/v2/outbound-routes/templates'),
      page.waitForResponse('**/freepbx/rest/v2/outbound-routes'),
    ])

    await page.goto('./setup/system')
    await settingsLoaded
    await expect(page.getByRole('combobox', { name: 'PBX language' })).toHaveValue('English')
    releaseConfig()

    await expect(page.getByRole('combobox', { name: 'PBX country' })).toHaveValue('Italy')
  })

  test('keeps the country chosen before over the one of the PBX time zone', async ({ page }) => {
    await page.route('**/pbx/config.json', (route) =>
      route.fulfill({ json: { TIMEZONE: 'Europe/Rome' } }),
    )
    await page.addInitScript(() => localStorage.setItem('nethvoiceSetupCountry', 'de'))

    await page.goto('./setup/system')

    await expect(page.getByRole('combobox', { name: 'PBX country' })).toHaveValue('Germany')
  })

  test('saves a changed language, remembers the country and moves to the users step', async ({
    page,
    mockApi,
  }) => {
    mockApi.allowUnmockedCalls()

    await page.goto('./setup/system')

    await page.getByRole('combobox', { name: 'PBX country' }).click()
    await page.getByRole('option', { name: 'Italy' }).click()
    await page.getByRole('combobox', { name: 'PBX language' }).click()
    await page.getByRole('option', { name: 'Italian' }).click()
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page).toHaveURL(/\/pbx\/setup\/users$/)
    expect(mockApi.callsTo('PUT', LANGUAGE_PATH)[0].body).toEqual({ language: 'it' })
    expect(mockApi.callsTo('PUT', SETUP_PATH).at(-1)?.body).toEqual({
      step: 1,
    })
    expect(mockApi.callsTo('PUT', SETUP_COUNTRY_PATH).map((call) => call.body)).toEqual([
      { country: 'it' },
    ])
    expect(await page.evaluate(() => localStorage.getItem('nethvoiceSetupCountry'))).toBe('it')
  })

  test.describe('when the outbound routes already exist', () => {
    const DEFAULTS_PATH = `${REST_V2}/outbound-routes/defaults`
    const ITALIAN_ROUTES = ['national', 'cellphone', 'international', 'toll'].map(
      (kind, index) => ({
        route_id: index + 1,
        name: `${kind}_it`,
        trunks: [{ trunkid: 2, name: 'main_trunk' }],
      }),
    )

    test.beforeEach(({ mockApi }) => {
      mockWizardState(mockApi, 5)
      mockApi
        .on('GET', `${REST_V2}/outbound-routes`, v2OutboundRoutes(ITALIAN_ROUTES))
        .on('GET', `${REST_V2}/trunks`, v2Trunks([VOIP_TRUNK]))
        .on('PUT', DEFAULTS_PATH, v2({ names: ['national_de'], replaced: true }))
    })

    const chooseGermany = async (page: import('@playwright/test').Page) => {
      await page.goto('./setup/system')
      const country = page.getByRole('combobox', { name: 'PBX country' })
      await expect(country).toHaveValue('Italy')
      await country.click()
      await page.getByRole('option', { name: 'Germany' }).click()
      await page.getByRole('button', { name: 'Next', exact: true }).click()
    }

    test('replaces the default routes of the previous country and saves the new one', async ({
      page,
      mockApi,
    }) => {
      mockApi.allowUnmockedCalls()
      await chooseGermany(page)

      await expect(page).toHaveURL(/\/pbx\/setup\/users$/)
      expect(mockApi.callsTo('PUT', DEFAULTS_PATH).map((call) => call.body)).toEqual([
        { locale: 'de', trunk_ids: [VOIP_TRUNK.trunkid] },
      ])
      expect(mockApi.callsTo('PUT', SETUP_COUNTRY_PATH).map((call) => call.body)).toEqual([
        { country: 'de' },
      ])
    })

    test('does not touch the routes when the country stays the same', async ({ page, mockApi }) => {
      mockApi.allowUnmockedCalls()
      await page.goto('./setup/system')
      await expect(page.getByRole('combobox', { name: 'PBX country' })).toHaveValue('Italy')
      await page.getByRole('button', { name: 'Next', exact: true }).click()

      await expect(page).toHaveURL(/\/pbx\/setup\/users$/)
      expect(mockApi.callsTo('PUT', DEFAULTS_PATH)).toHaveLength(0)
      expect(mockApi.callsTo('PUT', SETUP_COUNTRY_PATH).map((call) => call.body)).toEqual([
        { country: 'it' },
      ])
    })

    test('asks before replacing routes that the administrator modified', async ({
      page,
      mockApi,
    }) => {
      mockApi.allowUnmockedCalls()
      mockApi.on('PUT', DEFAULTS_PATH, (request) =>
        (request.body as { force?: boolean }).force
          ? v2({ names: ['national_de'], replaced: true })
          : v2Error(409, 'routes_modified', [], 'outbound routes were modified'),
      )
      await chooseGermany(page)

      const modal = page.getByRole('dialog', { name: 'Replace outbound routes' })
      await expect(modal).toContainText('With Germany as PBX country')
      await modal.getByRole('button', { name: 'Cancel' }).click()
      await expect(modal).toHaveCount(0)
      await expect(page).toHaveURL(/\/pbx\/setup\/system$/)
      expect(mockApi.callsTo('PUT', SETUP_COUNTRY_PATH)).toHaveLength(0)
      expect(mockApi.callsTo('PUT', SETUP_PATH)).toHaveLength(0)

      await page.getByRole('button', { name: 'Next', exact: true }).click()
      await page
        .getByRole('dialog', { name: 'Replace outbound routes' })
        .getByRole('button', { name: 'Replace routes' })
        .click()

      await expect(page).toHaveURL(/\/pbx\/setup\/users$/)
      expect(mockApi.callsTo('PUT', DEFAULTS_PATH).at(-1)?.body).toEqual({
        locale: 'de',
        trunk_ids: [VOIP_TRUNK.trunkid],
        force: true,
      })
      expect(mockApi.callsTo('PUT', SETUP_COUNTRY_PATH).map((call) => call.body)).toEqual([
        { country: 'de' },
      ])
    })

    test('keeps the modified routes when the administrator chooses so', async ({
      page,
      mockApi,
    }) => {
      mockApi.allowUnmockedCalls()
      mockApi.on('PUT', DEFAULTS_PATH, v2Error(409, 'routes_modified'))
      await chooseGermany(page)

      await page
        .getByRole('dialog', { name: 'Replace outbound routes' })
        .getByRole('button', { name: 'Keep current routes' })
        .click()

      await expect(page).toHaveURL(/\/pbx\/setup\/users$/)
      expect(mockApi.callsTo('PUT', DEFAULTS_PATH)).toHaveLength(1)
      expect(mockApi.callsTo('PUT', SETUP_COUNTRY_PATH).map((call) => call.body)).toEqual([
        { country: 'de' },
      ])
    })
  })

  test('moves to the users step when only reading the saved data again fails', async ({
    page,
    mockApi,
  }) => {
    mockApi.allowUnmockedCalls()
    failFirstWizardReadAfterSave(mockApi)
    failFirstReadAfterSave(mockApi, `${REST_V2}/settings/language`, LANGUAGE_PATH, () =>
      v2PbxLanguage(LANGUAGES),
    )

    await page.goto('./setup/system')
    await page.getByRole('combobox', { name: 'PBX language' }).click()
    await page.getByRole('option', { name: 'Italian' }).click()
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page).toHaveURL(/\/pbx\/setup\/users$/)
    await expect(page.getByText('Cannot save the setup progress')).toHaveCount(0)
    expect(mockApi.callsTo('PUT', WIZARD_PATH).at(-1)?.body).toEqual({ step: 1 })
  })

  test('does not write the language when it did not change', async ({ page, mockApi }) => {
    mockApi.allowUnmockedCalls()

    await page.goto('./setup/system')
    await expect(page.getByRole('combobox', { name: 'PBX language' })).toHaveValue('English')
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page).toHaveURL(/\/pbx\/setup\/users$/)
    expect(mockApi.callsTo('PUT', LANGUAGE_PATH)).toHaveLength(0)
  })

  test('stays on the step when saving the language fails', async ({ page, mockApi }) => {
    mockApi.on('PUT', LANGUAGE_PATH, v2Error(500, 'internal_error'))

    await page.goto('./setup/system')
    await page.getByRole('combobox', { name: 'PBX language' }).click()
    await page.getByRole('option', { name: 'Italian' }).click()
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page.getByRole('main').getByText('Cannot save PBX language')).toBeVisible()
    await expect(page.getByTestId('toast-notifications')).not.toContainText('Cannot save')
    await expect(page).toHaveURL(/\/pbx\/setup\/system$/)
    expect(mockApi.callsTo('PUT', SETUP_PATH)).toHaveLength(0)
  })

  test('stays on the step and shows the error when saving the progress fails', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('PUT', SETUP_PATH, v2Error(500, 'internal_error'))

    await page.goto('./setup/system')
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page.getByRole('main').getByText('Cannot save the setup progress')).toBeVisible()
    await expect(page.getByTestId('toast-notifications')).not.toContainText('Cannot save')
    await expect(page).toHaveURL(/\/pbx\/setup\/system$/)
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeEnabled()
  })

  test('keeps the settings when reading them again fails', async ({ page, mockApi }) => {
    let failing = false
    mockApi.on('GET', `${REST_V2}/settings/language`, () =>
      failing
        ? v2Error(500, 'internal_error', [], 'db down')
        : v2PbxLanguage({ it: { default: false }, en: { default: true } }),
    )

    await page.clock.install()
    await page.goto('./setup/system')
    await expect(page.getByRole('combobox', { name: 'PBX language' })).toHaveValue('English')

    failing = true
    await page.clock.runFor(10_000)
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
    })

    await expect(page.getByText('Cannot retrieve system settings')).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'PBX language' })).toHaveValue('English')
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeEnabled()
  })

  test('shows a load error and blocks Next when settings cannot be read', async ({
    page,
    mockApi,
  }) => {
    let failing = true
    mockApi.on('GET', `${REST_V2}/settings/language`, () =>
      failing
        ? v2Error(500, 'internal_error', [], 'db down')
        : v2PbxLanguage({ it: { default: false }, en: { default: true } }),
    )

    await page.route('**/pbx/config.json', (route) =>
      route.fulfill({ json: { TIMEZONE: 'Europe/Rome' } }),
    )

    await page.goto('./setup/system')

    await expect(page.getByText('Cannot retrieve system settings')).toBeVisible()
    await expect(page.getByText('db down')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
    await expect(
      page.getByTestId('setup-pbx-time-zone').getByRole('definition').first(),
    ).toHaveText('Europe/Rome')

    failing = false
    await page.getByRole('button', { name: 'Retry' }).click()

    await expect(page.getByRole('combobox', { name: 'PBX language' })).toHaveValue('English')
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeEnabled()
  })

  test('Previous saves the setup as not started and goes back to the welcome page', async ({
    page,
    mockApi,
  }) => {
    mockWizardState(mockApi, 0)
    await page.goto('./setup/system')
    await page.getByRole('button', { name: 'Previous', exact: true }).click()

    await expect(page).toHaveURL(/\/pbx\/setup$/)
    await expect(page.getByRole('button', { name: 'Start setup' })).toBeVisible()
    expect(mockApi.callsTo('PUT', WIZARD_PATH).map((call) => call.body)).toEqual([{ step: null }])

    await page.reload()
    await expect(page).toHaveURL(/\/pbx\/setup$/)
    await expect(page.getByRole('button', { name: 'Start setup' })).toBeVisible()
  })

  test('moves the focus to the first field that is not valid', async ({ page, mockApi }) => {
    await page.goto('./setup/system')

    const country = page.getByRole('combobox', { name: 'PBX country' })
    await expect(country).toHaveValue('United Kingdom')
    await country.fill('')
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page.getByText('Choose a country')).toBeVisible()
    await expect(country).toBeFocused()
    expect(mockApi.callsTo('PUT', SETUP_PATH)).toHaveLength(0)
  })

  test('does not pick a country when Tab leaves the emptied field', async ({ page, mockApi }) => {
    await page.goto('./setup/system')

    const country = page.getByRole('combobox', { name: 'PBX country' })
    await expect(country).toHaveValue('United Kingdom')
    await country.fill('')
    await country.press('Tab')

    await expect(country).toHaveValue('')
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(page.getByText('Choose a country')).toBeVisible()
    expect(mockApi.callsTo('PUT', SETUP_PATH)).toHaveLength(0)
  })

  test('moves the focus to the title of the step', async ({ page }) => {
    await page.goto('./setup/system')

    await expect(page.getByRole('heading', { name: 'System settings', level: 1 })).toBeFocused()
    await expect(page.getByRole('progressbar', { name: 'Setup progress' })).toHaveAttribute(
      'aria-valuetext',
      'Step 1 of 6: System settings',
    )
  })

  test('shows the product name in the page title', async ({ page }) => {
    await page.goto('./setup')

    await expect(page).toHaveTitle('Welcome to NethVoice setup wizard - NethVoice')
  })
})
