//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import { expect, mockPermissions, REST_V2, test, v2, v2Error } from '../fixtures/mockApi'
import { v2OutboundRouteTemplates } from './routes-data'
import { v2OutboundRoutes, v2Providers, v2Trunks } from './trunks-data'

const TWT = { trunkid: 2, name: 'TWT-0212345678' }
const VODAFONE = { trunkid: 5, name: 'Vodafone-0698765432' }
const TIM = { trunkid: 7, name: 'TIM-0114455667' }
const AGENT = { trunkid: 1, name: 'VoiceAgentTrunk_2' }
const BACKUP = { trunkid: 9, name: 'Backup-0611223344' }
const DELETED = { trunkid: 42, name: null }

const TRUNKS = [
  { ...AGENT, tech: 'pjsip', provider: 'satellite-agent' },
  { ...TWT, tech: 'pjsip' },
  { ...VODAFONE, tech: 'pjsip' },
  { ...TIM, tech: 'pjsip' },
  { ...BACKUP, tech: 'pjsip', disabled: 'on' },
]

const KINDS = ['national', 'cellphone', 'international', 'toll']

const ROUTES = [
  { route_id: 1, name: 'national_it', seq: 0, outcid: '', trunks: [TWT, VODAFONE, TIM] },
  { route_id: 2, name: 'cellphone_it', seq: 1, trunks: [TWT, VODAFONE] },
  { route_id: 3, name: 'international_it', seq: 2, trunks: [TWT, VODAFONE, TIM] },
  { route_id: 4, name: 'toll_it', seq: 3, trunks: [] },
  { route_id: 8, name: 'Emergency', seq: 4, trunks: [VODAFONE, BACKUP, DELETED] },
]

const DEFAULTS = {
  en: KINDS.map((kind) => ({ name: `${kind}_en`, trunks: [AGENT, TWT, VODAFONE, TIM, BACKUP] })),
  it: KINDS.map((kind) => ({ name: `${kind}_it`, trunks: [AGENT, TWT, VODAFONE, TIM, BACKUP] })),
}

const OUTBOUND = `${REST_V2}/outbound-routes`
const ROUTE_TRUNKS = `${OUTBOUND}/:id/trunks`
const CREATE_DEFAULTS = `${OUTBOUND}/defaults`

type OpenedWindows = { __openedUrls?: string[] }

const recordWindowOpen = (page: Page) =>
  page.addInitScript(() => {
    const target = window as unknown as OpenedWindows

    target.__openedUrls = []
    window.open = (url?: string | URL) => {
      target.__openedUrls?.push(String(url))
      return null
    }
  })

const openedUrls = (page: Page) =>
  page.evaluate(() => (window as unknown as OpenedWindows).__openedUrls ?? [])

const savedViewState = (page: Page, id: string) =>
  page.evaluate(
    (preference) =>
      (JSON.parse(localStorage.getItem('preferences-admin') ?? '{}')[preference] ?? null)?.state ??
      null,
    `${id}ViewState`,
  )

const FULL_ACCESS = ['dashboard', 'users', 'trunks', 'routes', 'phones', 'agents', 'integrations']

const routeRow = (page: Page, title: string) =>
  page
    .getByRole('grid', { name: 'Outbound routes' })
    .getByRole('row')
    .filter({ has: page.getByText(title, { exact: true }) })

test.describe('routes: outbound', () => {
  test.beforeEach(async ({ page, signedIn, mockApi }) => {
    void signedIn
    mockApi
      .on('GET', OUTBOUND, v2OutboundRoutes(ROUTES))
      .on('GET', `${OUTBOUND}/templates`, v2OutboundRouteTemplates(DEFAULTS))
      .on('PUT', ROUTE_TRUNKS, v2())
      .on('POST', CREATE_DEFAULTS, v2({ names: [] }, 201))
      .on('GET', `${REST_V2}/trunks`, v2Trunks(TRUNKS))
      .on('GET', `${REST_V2}/providers`, v2Providers([]))
    await recordWindowOpen(page)
  })

  test('labels the trunks with their name as the trunks page does', async ({ page, mockApi }) => {
    mockApi
      .on(
        'GET',
        `${REST_V2}/trunks`,
        v2Trunks([
          {
            trunkid: 2,
            tech: 'pjsip',
            name: 'main_trunk',
            outcid: '0212345678',
            provider: 'twt',
            details: { sip_server: 'sip.example.org', codecs: 'alaw' },
          },
        ]),
      )
      .on(
        'GET',
        `${REST_V2}/providers`,
        v2Providers([{ id: 13, provider: 'twt', description: 'TWT', codecs: 'ulaw,alaw' }]),
      )
    await page.goto('./routes/outbound')

    await expect(routeRow(page, 'National')).toContainText('main_trunk')
    await expect(routeRow(page, 'National')).toContainText('Vodafone-0698765432')
    await expect(routeRow(page, 'National')).not.toContainText('TWT–0212345678')

    await routeRow(page, 'National').getByRole('button', { name: /Edit/ }).click()
    const drawer = page.getByRole('dialog')
    const trunks = drawer.getByRole('list', { name: 'Trunk priority' }).getByRole('listitem')
    await expect(trunks.first()).toContainText('main_trunk')
    await expect(trunks.first()).not.toContainText('TWT–0212345678')
  })

  test('lists default and custom routes with their trunks in priority order', async ({ page }) => {
    await page.goto('./routes/outbound')

    const rows = page.getByRole('grid', { name: 'Outbound routes' }).getByRole('row')

    await expect(rows).toHaveCount(6)
    await expect(rows.nth(1)).toContainText('National')
    await expect(rows.nth(1)).toContainText('Calls within the country')
    await expect(rows.nth(1).getByRole('listitem')).toHaveText([
      'TWT-0212345678',
      'Vodafone-0698765432',
      'TIM-0114455667',
    ])
    await expect(routeRow(page, 'Toll')).toContainText('No trunks: calls cannot be placed')
    await expect(routeRow(page, 'Emergency')).toContainText('Custom route')
    await expect(routeRow(page, 'Emergency').getByRole('listitem')).toHaveText([
      'Vodafone-0698765432',
      /Backup-0611223344\s*Disabled/,
      /42\s*Deleted/,
    ])
  })

  test('clears a filter that matches no route', async ({ page }) => {
    await page.goto('./routes/outbound')

    const rows = page.getByRole('grid', { name: 'Outbound routes' }).getByRole('row')

    await page.getByRole('textbox', { name: 'Filter routes' }).fill('nothing matches')
    await expect(page.getByText('No routes found')).toBeVisible()
    await expect(page.getByText('Try different or fewer words.')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filter' }).last().click()
    await expect(page.getByRole('textbox', { name: 'Filter routes' })).toHaveValue('')
    await expect(rows).toHaveCount(6)
  })

  test('clears only the text filter from the empty state and keeps the sort', async ({ page }) => {
    await page.goto('./routes/outbound')

    const rows = page.getByRole('grid', { name: 'Outbound routes' }).getByRole('row')
    const clearFilter = page.getByRole('button', { name: 'Clear filter' })

    await expect(rows).toHaveCount(6)
    await expect(page.getByRole('button', { name: 'Reset filters' })).toHaveCount(0)
    await expect(clearFilter).toHaveCount(0)
    await page.getByRole('button', { name: 'Open sort menu' }).click()
    await page.getByRole('menuitem', { name: 'Descending' }).click()
    await page.keyboard.press('Escape')
    await expect(rows.nth(1)).toContainText('Emergency')

    await page.getByRole('textbox', { name: 'Filter routes' }).fill('nothing matches')
    await expect(page.getByText('No routes found')).toBeVisible()
    await clearFilter.click()

    await expect(page.getByRole('textbox', { name: 'Filter routes' })).toHaveValue('')
    await expect(rows).toHaveCount(6)
    await expect(rows.nth(1)).toContainText('Emergency')
    await expect(clearFilter).toHaveCount(0)
    await expect
      .poll(() => savedViewState(page, 'outboundRoutesTable'))
      .toEqual({ sortDescending: true })
  })

  test('warns about the routes whose trunks are all disabled', async ({ page, mockApi }) => {
    mockApi
      .on(
        'GET',
        OUTBOUND,
        v2OutboundRoutes([{ route_id: 1, name: 'national_it', trunks: [BACKUP] }]),
      )
      .on(
        'GET',
        `${REST_V2}/trunks`,
        v2Trunks([
          { ...AGENT, tech: 'pjsip', provider: 'satellite-agent' },
          { ...BACKUP, tech: 'pjsip', disabled: 'on' },
        ]),
      )
    await page.goto('./routes/outbound')

    await expect(routeRow(page, 'National')).toContainText(
      'No enabled trunks: calls cannot be placed',
    )

    await routeRow(page, 'National').getByRole('button', { name: /Edit/ }).click()
    const addTrunk = page.getByRole('dialog').getByRole('button', { name: 'Add trunk' })
    await expect(addTrunk).toBeDisabled()
    await addTrunk.locator('..').focus()
    await expect(
      page.getByRole('tooltip', {
        name: 'All trunks are disabled: enable a trunk to add it to this route.',
      }),
    ).toBeVisible()
    await page.mouse.move(0, 0)
    await addTrunk.hover({ force: true })
    await expect(
      page.getByRole('tooltip', {
        name: 'All trunks are disabled: enable a trunk to add it to this route.',
      }),
    ).toBeVisible()
  })

  test('tells apart the routes of two countries', async ({ page, mockApi }) => {
    mockApi.on(
      'GET',
      OUTBOUND,
      v2OutboundRoutes([
        { route_id: 1, name: 'national_it', trunks: [TWT] },
        { route_id: 2, name: 'national_en', trunks: [TWT] },
      ]),
    )
    await page.goto('./routes/outbound')

    await expect(routeRow(page, 'National (Italy)')).toBeVisible()
    await expect(routeRow(page, 'National (United Kingdom)')).toBeVisible()
  })

  test('opens the FreePBX page of one route only from its menu', async ({ page }) => {
    await page.goto('./routes/outbound')

    await expect(routeRow(page, 'Emergency')).toBeVisible()
    await expect(page.getByRole('button', { name: /Advanced settings/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Open the menu of route Emergency' }).click()
    await page.getByRole('menuitem', { name: 'Route advanced settings' }).click()

    expect(await openedUrls(page)).toEqual([
      '/freepbx/admin/config.php?display=routing&view=form&id=8',
    ])
  })

  test('reports a load error and retries', async ({ page, mockApi }) => {
    let failing = true

    mockApi.on('GET', OUTBOUND, () =>
      failing ? v2Error(500, 'internal_error') : v2OutboundRoutes(ROUTES),
    )

    await page.goto('./routes/outbound')
    await expect(page.getByText('Cannot retrieve outbound routes')).toBeVisible()

    failing = false
    await page.getByRole('button', { name: 'Retry' }).click()

    await expect(routeRow(page, 'National')).toBeVisible()
  })

  test('creates the default routes of the chosen country when there are none', async ({
    page,
    mockApi,
  }) => {
    let created = false

    mockApi
      .on('GET', OUTBOUND, () => v2OutboundRoutes(created ? ROUTES : []))
      .on('POST', CREATE_DEFAULTS, () => {
        created = true
        return v2({ names: KINDS.map((kind) => `${kind}_it`) }, 201)
      })

    await page.goto('./routes/outbound')
    await expect(page.getByText('No outbound routes configured')).toBeVisible()
    await page.getByRole('button', { name: 'Create default routes' }).click()

    const modal = page.getByRole('dialog')

    await modal.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(modal.getByText('Choose a country')).toBeVisible()
    await expect(modal.getByRole('combobox', { name: 'PBX country' })).toBeFocused()
    expect(mockApi.callsTo('POST', CREATE_DEFAULTS)).toHaveLength(0)

    await modal.getByRole('combobox', { name: 'PBX country' }).click()
    await page.getByRole('option', { name: 'Italy' }).click()
    await modal.getByRole('button', { name: 'Create', exact: true }).click()

    await expect.poll(() => mockApi.callsTo('POST', CREATE_DEFAULTS).length).toBe(1)
    await expect(modal).toBeHidden()
    expect(mockApi.callsTo('POST', CREATE_DEFAULTS)[0].body).toEqual({
      locale: 'it',
      trunk_ids: [TWT.trunkid, VODAFONE.trunkid, TIM.trunkid],
    })
    await expect(routeRow(page, 'National')).toBeVisible()
  })

  test('explains that the routes were created in the meantime', async ({ page, mockApi }) => {
    let listed = 0

    mockApi.on('GET', OUTBOUND, () => {
      listed += 1
      return v2OutboundRoutes(listed === 1 ? [] : ROUTES)
    })

    await page.goto('./routes/outbound')
    await expect(page.getByText('No outbound routes configured')).toBeVisible()
    await page.getByRole('button', { name: 'Create default routes' }).click()

    const modal = page.getByRole('dialog')

    await modal.getByRole('combobox', { name: 'PBX country' }).click()
    await page.getByRole('option', { name: 'Italy' }).click()
    await modal.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(modal.getByText('Cannot create default outbound routes')).toBeVisible()
    await expect(
      modal.getByText(
        'The outbound routes have already been created. Close the dialog to see them.',
      ),
    ).toBeVisible()
    await expect(page.getByText('Outbound routes created')).toHaveCount(0)
    expect(mockApi.callsTo('POST', CREATE_DEFAULTS)).toHaveLength(0)

    await modal.getByRole('button', { name: 'Cancel' }).click()
    await expect(routeRow(page, 'National')).toBeVisible()
  })

  test('reorders, removes and adds trunks, then saves the trunks of the route', async ({
    page,
    mockApi,
  }) => {
    await page.goto('./routes/outbound')
    await routeRow(page, 'Cellphone').getByRole('button', { name: /Edit/ }).click()

    const drawer = page.getByRole('dialog')
    const trunks = drawer.getByRole('list', { name: 'Trunk priority' }).getByRole('listitem')

    await expect(drawer.getByRole('heading', { name: 'Edit Cellphone' })).toBeVisible()
    await expect(trunks).toHaveText([/TWT-0212345678/, /Vodafone-0698765432/])

    await expect(drawer.getByRole('button', { name: /^Move / })).toHaveCount(0)
    await drawer.getByRole('button', { name: /^Reorder Vodafone-0698765432,/ }).focus()
    await page.keyboard.press('ArrowUp')
    await expect(trunks).toHaveText([/Vodafone-0698765432/, /TWT-0212345678/])
    await expect(
      drawer.getByRole('button', { name: /^Reorder Vodafone-0698765432, position 1 of 2/ }),
    ).toBeFocused()

    await drawer.getByRole('button', { name: 'Remove TWT-0212345678' }).click()
    await drawer.getByRole('button', { name: 'Add trunk' }).click()
    await expect(page.getByRole('menuitem')).toHaveText(['TWT-0212345678', 'TIM-0114455667'])
    await page.getByRole('menuitem', { name: 'TIM-0114455667' }).click()
    await expect(trunks).toHaveText([/Vodafone-0698765432/, /TIM-0114455667/])

    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(drawer).toBeHidden()
    const saved = mockApi.callsTo('PUT', ROUTE_TRUNKS)
    expect(saved.map((call) => call.path)).toEqual([`${OUTBOUND}/2/trunks`])
    expect(saved[0].body).toEqual({ trunk_ids: [VODAFONE.trunkid, TIM.trunkid] })
    await expect(page.getByText('Outbound route updated')).toBeVisible()
    await expect(page.getByText('Outbound route Cellphone has been updated.')).toBeVisible()
  })

  test('reorders the trunks with the move buttons on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('./routes/outbound')
    await routeRow(page, 'Cellphone').getByRole('button', { name: /Edit/ }).click()

    const drawer = page.getByRole('dialog')
    const trunks = drawer.getByRole('list', { name: 'Trunk priority' }).getByRole('listitem')

    await drawer.getByRole('button', { name: 'Move Vodafone-0698765432 up' }).click()
    await expect(trunks).toHaveText([/Vodafone-0698765432/, /TWT-0212345678/])
    await expect(
      drawer.getByRole('button', { name: 'Move Vodafone-0698765432 down' }),
    ).toBeFocused()
  })

  test('asks before discarding the changes and keeps the drawer open while saving', async ({
    page,
    mockApi,
  }) => {
    let release = () => {}
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })

    mockApi.on('PUT', ROUTE_TRUNKS, async () => {
      await pending
      return v2()
    })
    await page.goto('./routes/outbound')
    await routeRow(page, 'Cellphone').getByRole('button', { name: /Edit/ }).click()

    const drawer = page.getByRole('dialog').filter({ hasText: 'Edit Cellphone' })
    const drawerTitle = drawer.getByRole('heading', { name: 'Edit Cellphone' })

    await drawer.getByRole('button', { name: 'Remove TWT-0212345678' }).click()
    await page.keyboard.press('Escape')

    const discard = page.getByRole('dialog', { name: 'Unsaved changes' })

    await expect(discard.getByRole('heading', { name: 'Unsaved changes' })).toBeVisible()
    await discard.getByRole('button', { name: 'Keep editing' }).click()
    await expect(discard).toBeHidden()
    await expect(drawerTitle).toBeVisible()

    await drawer.getByRole('button', { name: 'Save' }).click()
    await page.keyboard.press('Escape')
    await expect(drawerTitle).toBeVisible()

    release()
    await expect(drawerTitle).toBeHidden()
  })

  test('explains that the route was deleted in the meantime', async ({ page, mockApi }) => {
    mockApi.on('PUT', ROUTE_TRUNKS, v2Error(404, 'route_not_found'))
    await page.goto('./routes/outbound')
    await routeRow(page, 'Cellphone').getByRole('button', { name: /Edit/ }).click()

    const drawer = page.getByRole('dialog')

    await drawer.getByRole('button', { name: 'Remove TWT-0212345678' }).click()
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(drawer.getByText('This route no longer exists.')).toBeVisible()
    expect(mockApi.callsTo('PUT', ROUTE_TRUNKS)).toHaveLength(1)
  })

  test('reorders trunks by drag and drop', async ({ page, mockApi }) => {
    await page.goto('./routes/outbound')
    await routeRow(page, 'National').getByRole('button', { name: /Edit/ }).click()

    const drawer = page.getByRole('dialog')
    const trunks = drawer.getByRole('list', { name: 'Trunk priority' }).getByRole('listitem')

    await expect(trunks).toHaveCount(3)
    await trunks.nth(2).dragTo(trunks.nth(0))
    await expect(trunks).toHaveText([/TIM-0114455667/, /TWT-0212345678/, /Vodafone-0698765432/])

    await drawer.getByRole('button', { name: 'Save' }).click()
    await expect.poll(() => mockApi.callsTo('PUT', ROUTE_TRUNKS).length).toBe(1)
    await expect(drawer).toBeHidden()

    const [call] = mockApi.callsTo('PUT', ROUTE_TRUNKS)
    expect(call.path).toBe(`${OUTBOUND}/1/trunks`)
    expect(call.body).toEqual({ trunk_ids: [TIM.trunkid, TWT.trunkid, VODAFONE.trunkid] })
  })

  test('closes without saving when nothing changed', async ({ page, mockApi }) => {
    await page.goto('./routes/outbound')
    await routeRow(page, 'Emergency').getByRole('button', { name: /Edit/ }).click()

    const drawer = page.getByRole('dialog')

    await drawer.getByRole('button', { name: 'Save' }).click()
    await expect(drawer).toBeHidden()
    expect(mockApi.callsTo('PUT', ROUTE_TRUNKS)).toHaveLength(0)
  })

  test('keeps the drawer open and shows the error when saving fails', async ({ page, mockApi }) => {
    mockApi.on('PUT', ROUTE_TRUNKS, v2Error(500, 'internal_error', [], 'An error occurred'))

    await page.goto('./routes/outbound')
    await routeRow(page, 'Toll').getByRole('button', { name: /Edit/ }).click()

    const drawer = page.getByRole('dialog')

    await expect(drawer.getByText('No trunks', { exact: true })).toBeVisible()
    await expect(
      drawer.getByText('Add a trunk to this route to enable outbound calls.'),
    ).toBeVisible()
    await expect(drawer.getByText('The first trunk has the highest priority.')).toHaveCount(0)
    await drawer.getByRole('button', { name: 'Add trunk' }).click()
    await page.getByRole('menuitem', { name: 'TWT-0212345678' }).click()
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(drawer.getByText('Cannot save route')).toBeVisible()
    await expect(
      drawer.getByText('The server could not complete the request (error 500). Try again later.'),
    ).toBeVisible()
    await expect(drawer.getByText('An error occurred')).toHaveCount(0)
  })
})

test.describe('routes: outbound, read-only access', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockPermissions(mockApi, ['routes'], 'viewer', ['routes'])
    mockApi
      .on('GET', OUTBOUND, v2OutboundRoutes(ROUTES))
      .on('GET', `${OUTBOUND}/templates`, v2OutboundRouteTemplates(DEFAULTS))
      .on('GET', `${REST_V2}/trunks`, v2Trunks(TRUNKS))
      .on('GET', `${REST_V2}/providers`, v2Providers([]))
  })

  test('shows the routes and their trunks without changing them', async ({ page }) => {
    await page.goto('./routes/outbound')

    await expect(page.getByTestId('read-only-notice')).toContainText('Read-only access')
    await expect(routeRow(page, 'National').getByRole('listitem')).toHaveText([
      'TWT-0212345678',
      'Vodafone-0698765432',
      'TIM-0114455667',
    ])
    await expect(page.getByRole('button', { name: /^Edit/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Open the menu of route/ })).toHaveCount(0)
  })

  test('shows the empty state without the create button', async ({ page, mockApi }) => {
    mockApi.on('GET', OUTBOUND, v2OutboundRoutes([]))
    await page.goto('./routes/outbound')

    await expect(page.getByText('No outbound routes configured')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create default routes' })).toHaveCount(0)
  })

  test('keeps the routes editable for an administrator who can write them', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['routes'], 'operator')
    await page.goto('./routes/outbound')

    await expect(page.getByTestId('read-only-notice')).toHaveCount(0)
    await expect(routeRow(page, 'National').getByRole('button', { name: /^Edit/ })).toBeVisible()
  })

  test('opens the FreePBX page of a route for an administrator with full access that is not read-only', async ({
    page,
    mockApi,
  }) => {
    await recordWindowOpen(page)
    mockPermissions(mockApi, FULL_ACCESS, 'operator', [], {}, true)
    mockApi.on('POST', `${REST_V2}/freepbx-sessions`, v2(null, 201))
    await page.goto('./routes/outbound')

    await expect(routeRow(page, 'Emergency')).toBeVisible()
    await expect
      .poll(() => mockApi.callsTo('POST', `${REST_V2}/freepbx-sessions`).length)
      .toBeGreaterThan(0)
    await page.getByRole('button', { name: 'Open the menu of route Emergency' }).click()
    await page.getByRole('menuitem', { name: 'Route advanced settings' }).click()

    expect(await openedUrls(page)).toEqual([
      '/freepbx/admin/config.php?display=routing&view=form&id=8',
    ])
  })

  test('offers no FreePBX page to an administrator with read-only full access', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, FULL_ACCESS, 'viewer', FULL_ACCESS)
    await page.goto('./routes/outbound')

    await expect(routeRow(page, 'Emergency')).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Open the menu of route Emergency' }),
    ).toHaveCount(0)
    expect(mockApi.callsTo('POST', `${REST_V2}/freepbx-sessions`)).toHaveLength(0)
  })
})
