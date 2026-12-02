//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import { expect, mockPermissions, test } from '../fixtures/mockApi'
import { EMPTY_VISUAL_PLAN } from './visual-plan-data'

const INBOUND_ROUTES = {
  destinations: {
    'ext-queues,400,1': {
      destination: 'ext-queues,400,1',
      description: '400 Customer service',
      module: 'queues',
      name: 'Queues',
      edit_url: '',
    },
    'ivr-1,s,1': {
      destination: 'ivr-1,s,1',
      description: 'Main menu',
      module: 'ivr',
      name: 'IVR',
      edit_url: '',
    },
  },
  routes: [
    {
      extension: '123',
      cidnum: '345',
      description: 'Test',
      destination: 'ext-queues,400,1',
      privacyman: 0,
      mohclass: 'default',
    },
    {
      extension: '0212345670',
      cidnum: '',
      description: 'Main office number',
      destination: 'ivr-1,s,1',
    },
  ],
}

const ANY_DID_ROUTES = {
  destinations: INBOUND_ROUTES.destinations,
  routes: [
    { extension: '', cidnum: '', description: 'Fallback', destination: 'ivr-1,s,1' },
    { extension: '', cidnum: '0612345678', description: 'VIP', destination: 'ext-queues,999,1' },
  ],
}

const savedViewState = (page: Page, id: string) =>
  page.evaluate(
    (preference) =>
      (JSON.parse(localStorage.getItem('preferences-admin') ?? '{}')[preference] ?? null)?.state ??
      null,
    `${id}ViewState`,
  )

test.describe('routes: inbound', () => {
  test.beforeEach(async ({ signedIn, mockApi }) => {
    void signedIn
    mockApi.on('GET', '/freepbx/rest/inboundroutes', { json: INBOUND_ROUTES })
  })

  test('shows Updating only when a refresh takes more than half a second', async ({
    page,
    mockApi,
  }) => {
    let release = () => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })

    await page.clock.install()
    await page.goto('./routes/inbound')
    const rows = page.getByRole('grid', { name: 'Inbound routes' }).getByRole('row')
    await expect(rows).toHaveCount(3)
    await page.clock.pauseAt(Date.now() + 10_000)

    mockApi.on('GET', '/freepbx/rest/inboundroutes', async () => {
      await released
      return { json: INBOUND_ROUTES }
    })
    const calls = mockApi.callsTo('GET', '/freepbx/rest/inboundroutes').length
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect
      .poll(() => mockApi.callsTo('GET', '/freepbx/rest/inboundroutes').length)
      .toBeGreaterThan(calls)
    await expect(page.getByText('Updating…')).toHaveCount(0)

    await page.clock.runFor(600)
    await expect(page.getByText('Updating…')).toBeVisible()
    await expect(rows).toHaveCount(3)

    release()
  })

  test('names the tabs without repeating the page title and keeps the full table names', async ({
    page,
    mockApi,
  }) => {
    mockApi
      .on('GET', '/freepbx/rest/outboundroutes', {
        json: [{ route_id: 1, name: 'Emergency', seq: 0, trunks: [] }],
      })
      .on('GET', '/freepbx/rest/outboundroutes/defaults', { json: { en: [], it: [] } })
      .on('GET', '/freepbx/rest/trunks', { json: [] })
      .on('GET', '/freepbx/rest/providers', { json: [] })
    await page.goto('./routes/inbound')

    await expect(page.getByRole('heading', { name: 'Routes', level: 1 })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Inbound', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Outbound', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Inbound routes', exact: true })).toHaveCount(0)
    await expect(page.getByRole('grid', { name: 'Inbound routes' })).toBeVisible()

    await page.getByRole('link', { name: 'Outbound', exact: true }).click()
    await expect(page).toHaveURL(/\/routes\/outbound$/)
    await expect(page.getByRole('grid', { name: 'Outbound routes' })).toBeVisible()
  })

  test('lists routes with their resolved destination', async ({ page }) => {
    await page.goto('./routes/inbound')

    const rows = page.getByRole('grid', { name: 'Inbound routes' }).getByRole('row')

    await expect(rows).toHaveCount(3)
    await expect(rows.nth(1)).toContainText('Main office number')
    await expect(rows.nth(1)).toContainText('0212345670')
    await expect(rows.nth(1)).toContainText('IVR: Main menu')
    await expect(rows.nth(2)).toContainText('Test')
    await expect(rows.nth(2)).toContainText('123 from 345')
    await expect(rows.nth(2)).toContainText('Queue: Customer service (400)')
  })

  test('names the way a call is terminated as the Visual Plan does', async ({ page, mockApi }) => {
    mockApi.on('GET', '/freepbx/rest/inboundroutes', {
      json: {
        destinations: {
          'app-blackhole,hangup,1': {
            destination: 'app-blackhole,hangup,1',
            description: 'Hangup',
            category: 'Terminate Call',
          },
        },
        routes: [
          {
            extension: '0212345671',
            cidnum: '',
            description: 'Closed line',
            destination: 'app-blackhole,hangup,1',
          },
        ],
      },
    })

    await page.goto('./routes/inbound')

    const row = page.getByRole('grid', { name: 'Inbound routes' }).getByRole('row').nth(1)
    await expect(row).toContainText('Terminate call: Hang up')
    await expect(row).not.toContainText('Hangup')
  })

  test('names the routes without a DID and flags the missing destinations', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('GET', '/freepbx/rest/inboundroutes', { json: ANY_DID_ROUTES })
    mockApi.on('POST', '/freepbx/rest/inboundroutes/delete', { status: 200 })

    await page.goto('./routes/inbound')

    const rows = page.getByRole('grid', { name: 'Inbound routes' }).getByRole('row')

    await expect(rows.nth(1)).toContainText('Any DID')
    await expect(rows.nth(1)).toContainText('IVR: Main menu')
    await expect(rows.nth(2)).toContainText('Any DID from 0612345678')
    await expect(rows.nth(2)).toContainText('Invalid destination')
    await expect(rows.nth(2)).not.toContainText('ext-queues')

    await page.getByRole('textbox', { name: 'Filter routes' }).fill('queues')
    await expect(page.getByText('No routes found')).toBeVisible()
    await expect(page.getByText('Try changing your search filters.')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filter' }).last().click()
    await expect(page.getByRole('textbox', { name: 'Filter routes' })).toHaveValue('')

    await page.getByRole('button', { name: 'Open the menu of route VIP' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await expect(page.getByRole('dialog')).toContainText(
      'Inbound route VIP will be permanently deleted.',
    )
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
    await expect(page.getByText('Inbound route VIP has been deleted.')).toBeVisible()
  })

  test('filters the routes and clears the filters', async ({ page }) => {
    await page.goto('./routes/inbound')

    const rows = page.getByRole('grid', { name: 'Inbound routes' }).getByRole('row')

    await page.getByRole('textbox', { name: 'Filter routes' }).fill('queue')
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(1)).toContainText('123 from 345')

    await page.getByRole('textbox', { name: 'Filter routes' }).fill('nothing matches')
    await expect(page.getByText('No routes found')).toBeVisible()

    await expect(page.getByRole('button', { name: 'Reset filters' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Clear filter' }).first().click()
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(2)).toContainText('123 from 345')
  })

  test('clears only the text filter from the toolbar and keeps the sort', async ({ page }) => {
    await page.goto('./routes/inbound')

    const rows = page.getByRole('grid', { name: 'Inbound routes' }).getByRole('row')
    const clearFilter = page.getByRole('button', { name: 'Clear filter' })

    await expect(rows).toHaveCount(3)
    const lastRoute = (await rows.nth(2).textContent()) ?? ''
    await expect(clearFilter).toBeEnabled()
    await page.getByRole('button', { name: 'Open sort menu' }).click()
    await page.getByRole('menuitem', { name: 'Descending' }).click()
    await page.keyboard.press('Escape')
    await expect(rows.nth(1)).toHaveText(lastRoute)
    await expect(clearFilter).toBeEnabled()

    await page.getByRole('textbox', { name: 'Filter routes' }).fill('queue')
    await expect(rows).toHaveCount(2)
    await clearFilter.click()

    await expect(page.getByRole('textbox', { name: 'Filter routes' })).toHaveValue('')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(1)).toHaveText(lastRoute)
    await expect(clearFilter).toBeEnabled()
    await expect
      .poll(() => savedViewState(page, 'inboundRoutesTable'))
      .toEqual({ sortDescending: true })
  })

  test('shows an empty state', async ({ page, mockApi }) => {
    mockApi.on('GET', '/freepbx/rest/inboundroutes', { json: { destinations: [], routes: [] } })

    await page.goto('./routes/inbound')

    await expect(page.getByText('No inbound routes configured')).toBeVisible()
    await expect(
      page.getByText('Create inbound routes with the Visual Plan to handle incoming calls.'),
    ).toBeVisible()
    await expect(page.getByRole('grid')).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: 'Filter routes' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Create route/ })).toHaveCount(1)
  })

  test('reports a load error and retries', async ({ page, mockApi }) => {
    let failing = true

    mockApi.on('GET', '/freepbx/rest/inboundroutes', () =>
      failing ? { status: 500, json: 'An error occurred' } : { json: INBOUND_ROUTES },
    )

    await page.goto('./routes/inbound')
    await expect(page.getByText('Cannot retrieve inbound routes')).toBeVisible()

    failing = false
    await page.getByRole('button', { name: 'Retry' }).click()

    await expect(page.getByRole('grid', { name: 'Inbound routes' }).getByRole('row')).toHaveCount(3)
  })

  test('opens the Visual Plan to create and to edit a route', async ({ page, mockApi }) => {
    mockApi.on('GET', '/freepbx/rest/visualplan', { json: EMPTY_VISUAL_PLAN })
    await page.goto('./routes/inbound')

    await page.getByRole('button', { name: /Create route/ }).click()
    await expect(page).toHaveURL(/\/routes\/visual-plan$/)

    await page.goto('./routes/inbound')
    await page.getByRole('button', { name: /route Test in the Visual Plan/ }).click()
    await expect(page).toHaveURL(/\/routes\/visual-plan\?route=123(%2F|\/)345$/)
  })

  test('deletes a route after confirmation', async ({ page, mockApi }) => {
    mockApi.on('POST', '/freepbx/rest/inboundroutes/delete', { status: 200 })

    await page.goto('./routes/inbound')
    await page.getByRole('button', { name: 'Open the menu of route Test' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()

    const modal = page.getByRole('dialog')

    await expect(modal).toContainText('Inbound route Test will be permanently deleted.')
    const listCalls = mockApi.callsTo('GET', '/freepbx/rest/inboundroutes').length

    await modal.getByRole('button', { name: 'Delete' }).click()

    await expect(modal).toBeHidden()
    expect(mockApi.callsTo('POST', '/freepbx/rest/inboundroutes/delete')[0].body).toEqual({
      extension: '123',
      cid: '345',
    })
    await expect
      .poll(() => mockApi.callsTo('GET', '/freepbx/rest/inboundroutes').length)
      .toBeGreaterThan(listCalls)
    await expect(page.getByText('Inbound route deleted')).toBeVisible()
  })

  test('keeps the modal open while deleting', async ({ page, mockApi }) => {
    let release = () => {}
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })

    mockApi.on('POST', '/freepbx/rest/inboundroutes/delete', async () => {
      await pending
      return { status: 200 }
    })

    await page.goto('./routes/inbound')
    await page.getByRole('button', { name: 'Open the menu of route Test' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()

    const modal = page.getByRole('dialog')

    await modal.getByRole('button', { name: 'Delete' }).click()
    await page.keyboard.press('Escape')
    await expect(modal.getByRole('heading', { name: 'Delete inbound route' })).toBeVisible()

    release()
    await expect(modal).toBeHidden()
  })

  test('closes the modal when the route was already deleted', async ({ page, mockApi }) => {
    mockApi.on('POST', '/freepbx/rest/inboundroutes/delete', { status: 404 })

    await page.goto('./routes/inbound')
    await page.getByRole('button', { name: 'Open the menu of route Main office number' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()

    await expect(page.getByRole('dialog')).toBeHidden()
    await expect(page.getByText('Route already deleted')).toBeVisible()
  })

  test('keeps the modal open and shows the error when the delete fails', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('POST', '/freepbx/rest/inboundroutes/delete', {
      status: 500,
      json: 'An error occurred',
    })

    await page.goto('./routes/inbound')
    await page.getByRole('button', { name: 'Open the menu of route Main office number' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()

    await expect(page.getByRole('dialog')).toContainText('Cannot delete route')
    expect(mockApi.callsTo('POST', '/freepbx/rest/inboundroutes/delete')[0].body).toEqual({
      extension: '0212345670',
      cid: '',
    })
  })
})

test.describe('routes: inbound, limited access', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockPermissions(mockApi, ['routes'], 'limited')
    mockApi.on('GET', '/freepbx/rest/inboundroutes', { json: INBOUND_ROUTES })
  })

  test('opens the Visual Plan read-only and keeps the other actions', async ({ page, mockApi }) => {
    mockApi.on('GET', '/freepbx/rest/visualplan', { json: EMPTY_VISUAL_PLAN })
    await page.goto('./routes/inbound')

    await expect(page.getByRole('button', { name: /^Edit route/ })).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: 'Open the menu of route Main office number' }),
    ).toBeVisible()

    await page.getByRole('button', { name: 'Details of route Test in the Visual Plan' }).click()
    await expect(page).toHaveURL(/\/routes\/visual-plan\?route=123(%2F|\/)345$/)
  })
})

test.describe('routes: inbound, read-only access', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockPermissions(mockApi, ['routes'], 'viewer', ['routes'])
    mockApi.on('GET', '/freepbx/rest/inboundroutes', { json: INBOUND_ROUTES })
  })

  test('shows the routes and opens the Visual Plan without changing them', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('GET', '/freepbx/rest/visualplan', { json: EMPTY_VISUAL_PLAN })
    await page.goto('./routes/inbound')

    await expect(page.getByTestId('read-only-notice')).toContainText('Read-only access')
    await expect(page.getByRole('grid', { name: 'Inbound routes' }).getByRole('row')).toHaveCount(3)
    await expect(page.getByRole('button', { name: /Create route/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Edit/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Open the menu of route/ })).toHaveCount(0)

    await page.getByRole('button', { name: 'Details of route Test in the Visual Plan' }).click()
    await expect(page).toHaveURL(/\/routes\/visual-plan\?route=123(%2F|\/)345$/)
  })

  test('shows the empty state without the create button', async ({ page, mockApi }) => {
    mockApi.on('GET', '/freepbx/rest/inboundroutes', { json: { destinations: [], routes: [] } })
    await page.goto('./routes/inbound')

    await expect(page.getByText('No inbound routes configured')).toBeVisible()
    await expect(page.getByRole('button', { name: /Create route/ })).toHaveCount(0)
  })
})
