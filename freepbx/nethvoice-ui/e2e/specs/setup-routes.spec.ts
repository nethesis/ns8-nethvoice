//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import {
  expect,
  mockWizardState,
  REST_V2,
  SETUP_PATH,
  test,
  type MockApi,
  v2,
  v2Error,
  v2Users,
} from '../fixtures/mockApi'
import { v2InboundRoutes, v2OutboundRouteTemplates, v2PbxLanguage } from './routes-data'
import { mockTrunksApi, v2Gateways, v2OutboundRoutes, v2Providers, v2Trunks } from './trunks-data'
import { nodesOutside, VISUAL_PLAN } from './visual-plan-data'

const OUTBOUND = `${REST_V2}/outbound-routes`
const TEMPLATES = `${OUTBOUND}/templates`
const CREATE_DEFAULTS = `${OUTBOUND}/defaults`
const ROUTE_TRUNKS = `${OUTBOUND}/:id/trunks`
const INBOUND = `${REST_V2}/inbound-routes`
const LANGUAGE = `${REST_V2}/settings/language`
const PLAN = `${REST_V2}/visual-plan`
const CHANGES = `${PLAN}/changes`
const LAYOUT = `${PLAN}/layout`

const TWT = { trunkid: 2, name: 'TWT-0212345678' }
const VODAFONE = { trunkid: 5, name: 'Vodafone-0698765432' }
const AGENT = { trunkid: 1, name: 'VoiceAgentTrunk_2' }

const TRUNKS = [
  { ...AGENT, tech: 'pjsip', provider: 'satellite-agent' },
  { ...TWT, tech: 'pjsip' },
  { ...VODAFONE, tech: 'pjsip' },
]

const KINDS = ['national', 'cellphone', 'international', 'toll']

const DEFAULTS = {
  en: KINDS.map((kind) => ({ name: `${kind}_en`, trunks: [AGENT, TWT, VODAFONE] })),
  it: KINDS.map((kind) => ({ name: `${kind}_it`, trunks: [AGENT, TWT, VODAFONE] })),
}

const ROUTES = KINDS.map((kind, index) => ({
  route_id: index + 1,
  name: `${kind}_it`,
  seq: index,
  trunks: [TWT, VODAFONE],
}))

const INBOUND_ROUTES = {
  destinations: {
    'ext-queues,400,1': {
      destination: 'ext-queues,400,1',
      description: '400 Sales',
      module: 'queues',
      name: 'Queues',
    },
  },
  routes: [
    {
      extension: '0212345670',
      cidnum: '',
      description: 'Sales department',
      destination: 'ext-queues,400,1',
    },
  ],
}

const mockSummary = (mockApi: MockApi) =>
  mockApi
    .on('GET', LANGUAGE, v2PbxLanguage({ it: { default: true } }))
    .on('GET', `${REST_V2}/users`, v2Users([]))
    .on('GET', `${REST_V2}/trunks`, v2Trunks([]))
    .on('GET', `${REST_V2}/gateways`, v2Gateways([]))

const setCountry = (page: Page, country: string) =>
  page.addInitScript((value) => localStorage.setItem('nethvoiceSetupCountry', value), country)

test.describe('setup wizard: inbound routes', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockWizardState(mockApi, 4)
    mockApi
      .on('GET', INBOUND, v2InboundRoutes(INBOUND_ROUTES))
      .on('GET', LANGUAGE, v2PbxLanguage({ it: { default: true } }))
      .on('GET', OUTBOUND, v2OutboundRoutes(ROUTES))
      .on('GET', TEMPLATES, v2OutboundRouteTemplates(DEFAULTS))
      .on('GET', `${REST_V2}/trunks`, v2Trunks([]))
      .on('GET', `${REST_V2}/providers`, v2Providers([]))
  })

  test('lists the inbound routes and moves to the outbound routes', async ({ page, mockApi }) => {
    await page.goto('./setup/inbound-routes')

    await expect(page.getByRole('heading', { name: 'Inbound routes', level: 1 })).toBeVisible()
    await expect(page.getByText('Step 4/6')).toBeVisible()
    await expect(
      page.getByText(
        'Define how incoming calls are routed to internal destinations, by number dialed, caller and time.',
      ),
    ).toBeVisible()
    await expect(page.getByRole('grid', { name: 'Inbound routes' })).toContainText(
      'Queue: Sales (400)',
    )
    await expect(page.getByRole('button', { name: /Create route/ })).toBeVisible()

    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page).toHaveURL(/\/nethvoice\/setup\/outbound-routes$/)
    expect(mockApi.callsTo('PUT', SETUP_PATH)[0].body).toEqual({
      step: 5,
    })
  })

  test('aligns Create route to the right of the description like the other steps', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('./setup/inbound-routes')

    const heading = await page
      .getByRole('heading', { name: 'Inbound routes', level: 1 })
      .boundingBox()
    const button = await page.getByRole('button', { name: /Create route/ }).boundingBox()
    const description = await page
      .getByText(
        'Define how incoming calls are routed to internal destinations, by number dialed, caller and time.',
      )
      .boundingBox()
    expect(Math.abs(button!.x + button!.width - (heading!.x + heading!.width))).toBeLessThanOrEqual(
      1,
    )
    expect(button!.y).toBeLessThan(description!.y + description!.height)
    expect(button!.y + button!.height).toBeGreaterThan(description!.y)
  })

  test('never saves a step after the summary while the wizard is in progress', async ({
    page,
    mockApi,
  }) => {
    mockWizardState(mockApi, 13)

    await page.goto('./setup/inbound-routes')
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page).toHaveURL(/\/nethvoice\/setup\/outbound-routes$/)
    expect(mockApi.callsTo('PUT', SETUP_PATH)[0].body).toEqual({
      step: 12,
    })
  })

  test('does not reopen a wizard completed in another session', async ({ page, mockApi }) => {
    mockApi.allowUnmockedCalls()

    await page.goto('./setup/inbound-routes')
    await expect(page.getByRole('heading', { name: 'Inbound routes', level: 1 })).toBeVisible()
    mockApi.on('GET', SETUP_PATH, v2({ setup: { step: 13, in_progress: false } }))
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page).toHaveURL(/\/nethvoice\/dashboard$/)
    await expect(page.getByText('Setup already completed')).toBeVisible()
    expect(mockApi.callsTo('PUT', SETUP_PATH)).toHaveLength(0)
  })

  test('shows an empty state when there are no inbound routes', async ({ page, mockApi }) => {
    mockApi.on('GET', INBOUND, v2InboundRoutes({ destinations: {}, routes: [] }))

    await page.goto('./setup/inbound-routes')

    await expect(page.getByText('No inbound routes configured')).toBeVisible()
    await expect(
      page.getByText('Create inbound routes with the Visual Plan to handle incoming calls.'),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create route' })).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeEnabled()
  })

  test('shows the name first and filters the routes without a reset button', async ({ page }) => {
    await page.goto('./setup/inbound-routes')

    const table = page.getByRole('grid', { name: 'Inbound routes' })
    await expect(table.getByRole('columnheader')).toHaveText([
      'Name',
      'Route',
      'Destination',
      'Actions',
    ])
    await expect(page.getByRole('button', { name: 'Clear filter' })).toHaveCount(0)

    await page.getByRole('textbox', { name: 'Filter routes' }).fill('nothing like this')
    await expect(page.getByText('No routes found')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filter' }).click()
    await expect(table).toContainText('Sales department')
  })
})

type InboundRoute = { extension: string; cidnum: string; description: string; destination: string }

const MAIN_NUMBER: InboundRoute = {
  extension: '0000000000',
  cidnum: '',
  description: 'Main number',
  destination: 'timeconditions,1,1',
}

const recordEditorTransition = (page: Page) =>
  page.evaluate(() => {
    const target = window as unknown as { editorTransition?: string }
    new MutationObserver((records, observer) => {
      for (const node of records.flatMap((record) => Array.from(record.addedNodes))) {
        if (node instanceof HTMLElement && node.getAttribute('aria-label') === 'Visual Plan') {
          const style = getComputedStyle(node)
          target.editorTransition = `${style.transitionProperty} ${style.transitionDuration}`
          observer.disconnect()
        }
      }
    }).observe(document.body, { childList: true, subtree: true })
  })

const editorTransition = (page: Page) =>
  page.evaluate(() => (window as unknown as { editorTransition?: string }).editorTransition)

const editNameOfMainMenu = async (page: Page, name: string) => {
  const editor = page.getByRole('dialog', { name: 'Visual Plan' })
  await editor.locator('.vue-flow').getByText('Main menu').click()
  await editor
    .getByRole('complementary', { name: 'Properties' })
    .getByLabel('Name', { exact: true })
    .fill(name)
}

test.describe('setup wizard: inbound route editor', () => {
  let inboundRoutes: InboundRoute[]

  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    inboundRoutes = [MAIN_NUMBER]
    mockWizardState(mockApi, 4)
    mockApi
      .on('GET', INBOUND, () => v2InboundRoutes({ destinations: {}, routes: inboundRoutes }))
      .on('GET', PLAN, v2({ visual_plan: VISUAL_PLAN }))
      .on('PUT', LAYOUT, v2())
  })

  test('creates a route full screen over the wizard and comes back to the updated list', async ({
    page,
    mockApi,
  }) => {
    inboundRoutes = []
    mockApi.on('POST', CHANGES, () => {
      inboundRoutes = [{ ...MAIN_NUMBER, extension: '0721999', description: 'Holiday line' }]
      return v2({ refs: { 'new-1': '0721999/' } })
    })
    await page.goto('./setup/inbound-routes')
    await recordEditorTransition(page)

    await page.getByRole('button', { name: 'Create route', exact: true }).click()

    await expect(page.context().pages()).toHaveLength(1)
    await expect(page).toHaveURL(/\/nethvoice\/setup\/inbound-routes\/editor$/)
    const editor = page.getByRole('dialog', { name: 'Visual Plan' })
    await expect(editor.getByRole('heading', { name: 'Create inbound route' })).toBeVisible()
    await expect(
      editor.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('listitem'),
    ).toHaveText(['Setup wizard', 'Inbound routes', 'Create inbound route'])
    await expect(editor.getByRole('button', { name: 'Create', exact: true })).toBeEnabled()
    expect(
      await page
        .getByRole('button', { name: 'Next', exact: true })
        .evaluate((button) => button.closest('[inert]') !== null),
    ).toBe(true)
    expect(await editorTransition(page)).toMatch(/opacity.* 0\.6s/)

    const inspector = editor.getByRole('complementary', { name: 'Properties' })
    await inspector.getByLabel('Name', { exact: true }).fill('Holiday line')
    await inspector.getByLabel('DID number').fill('0721999')
    await inspector.getByRole('combobox', { name: 'Destination', exact: true }).click()
    await page.getByRole('option', { name: /Office hours/ }).click()
    await editor.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(page.getByText('Inbound route created')).toBeVisible()
    await expect(page.getByText('Inbound route Holiday line has been created.')).toBeVisible()
    await expect(page).toHaveURL(/\/nethvoice\/setup\/inbound-routes$/)
    await expect(editor).toHaveCount(0)
    await expect(page.getByRole('grid', { name: 'Inbound routes' })).toContainText('Holiday line')
    await expect(page.getByText('Step 4/6')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create route', exact: true })).toBeFocused()
  })

  test('saves the changes to a route and comes back to the updated list', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('POST', CHANGES, () => {
      inboundRoutes = [{ ...MAIN_NUMBER, description: 'Main line' }]
      return v2({ refs: { '4': '4' } })
    })
    await page.goto('./setup/inbound-routes')

    await page.getByRole('button', { name: /Edit route Main number/ }).click()

    await expect(page).toHaveURL(/\/setup\/inbound-routes\/editor\?route=0000000000$/)
    const editor = page.getByRole('dialog', { name: 'Visual Plan' })
    await expect(
      editor.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('listitem'),
    ).toHaveText(['Setup wizard', 'Inbound routes', 'Main number'])
    await editNameOfMainMenu(page, 'Main menu 2')
    await expect(page.getByText('Unsaved changes')).toHaveCount(0)
    const listCalls = mockApi.callsTo('GET', INBOUND).length
    await editor.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Inbound route updated')).toBeVisible()
    await expect(page).toHaveURL(/\/nethvoice\/setup\/inbound-routes$/)
    await expect(page.getByRole('grid', { name: 'Inbound routes' })).toContainText('Main line')
    expect(mockApi.callsTo('GET', INBOUND).length).toBeGreaterThan(listCalls)
    expect(mockApi.callsTo('POST', CHANGES)).toHaveLength(1)
  })

  test('goes back to the step without changes when saving an unchanged route', async ({
    page,
    mockApi,
  }) => {
    await page.goto('./setup/inbound-routes/editor?route=0000000000%2F')
    const editor = page.getByRole('dialog', { name: 'Visual Plan' })
    await expect(editor.locator('.vue-flow').getByText('Main menu')).toBeVisible()

    await editor.getByRole('button', { name: 'Save' }).click()

    await expect(page).toHaveURL(/\/nethvoice\/setup\/inbound-routes$/)
    await page.waitForTimeout(700)
    expect(await page.getByText('Inbound route updated').count()).toBe(0)
    expect(mockApi.callsTo('POST', CHANGES)).toHaveLength(0)
  })

  test('goes back to the step with Escape like a drawer, also with an item selected', async ({
    page,
  }) => {
    await page.goto('./setup/inbound-routes')
    await page.getByRole('button', { name: /Edit route Main number/ }).click()
    const editor = page.getByRole('dialog', { name: 'Visual Plan' })
    await editor.locator('.vue-flow').getByText('Main menu').click()
    await expect(editor.getByRole('complementary', { name: 'Properties' })).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(/\/nethvoice\/setup\/inbound-routes$/)
    await expect(editor).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Edit route Main number/ })).toBeFocused()
  })

  test('closes a new route with Escape as soon as it opens', async ({ page }) => {
    inboundRoutes = []
    await page.goto('./setup/inbound-routes')
    await page.getByRole('button', { name: 'Create route', exact: true }).click()
    const editor = page.getByRole('dialog', { name: 'Visual Plan' })
    await expect(editor.getByRole('complementary', { name: 'Properties' })).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(/\/nethvoice\/setup\/inbound-routes$/)
    await expect(editor).toHaveCount(0)
  })

  test('opens a new route on a phone with the properties closed and the footer reachable', async ({
    page,
  }) => {
    inboundRoutes = []
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('./setup/inbound-routes')
    await page.getByRole('button', { name: 'Create route', exact: true }).click()
    const editor = page.getByRole('dialog', { name: 'Visual Plan' })

    await expect(editor.getByRole('button', { name: 'Cancel' })).toBeInViewport()
    await expect(editor.getByRole('button', { name: 'Create', exact: true })).toBeInViewport()
    await expect(page.getByRole('heading', { name: 'Properties' })).toHaveCount(0)
    await editor.getByRole('button', { name: 'Cancel' }).click()
    await expect(page).toHaveURL(/\/nethvoice\/setup\/inbound-routes$/)
  })

  test('asks before discarding the changes when leaving with Escape', async ({ page, mockApi }) => {
    await page.goto('./setup/inbound-routes/editor?route=0000000000%2F')
    const editor = page.getByRole('dialog', { name: 'Visual Plan' })
    await editNameOfMainMenu(page, 'Changed')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'Unsaved changes' })).toHaveCount(0)

    await editor.getByRole('button', { name: 'Fit to screen' }).click()
    await page.keyboard.press('Escape')

    const modal = page.getByRole('dialog', { name: 'Unsaved changes' })
    await expect(
      modal.getByText('The changes to inbound route Main number will be lost.'),
    ).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)
    await expect(page).toHaveURL(/\/setup\/inbound-routes\/editor/)
    expect(mockApi.callsTo('POST', CHANGES)).toHaveLength(0)
  })

  test('opens with the whole flow in view on a laptop screen', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('./setup/inbound-routes/editor?route=0000000000%2F')

    const canvas = page.getByRole('dialog', { name: 'Visual Plan' }).locator('.vue-flow')
    await expect(canvas.getByText('Alice Fox (201)')).toBeVisible()
    await expect(canvas.locator('.vue-flow__node')).toHaveCount(9)
    await expect.poll(() => nodesOutside(canvas)).toEqual([])
  })

  test('keeps Simulate call reachable on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('./setup/inbound-routes/editor?route=0000000000%2F')
    const editor = page.getByRole('dialog', { name: 'Visual Plan' })
    const simulate = editor.getByRole('button', { name: 'Simulate call' })
    await expect(simulate).toBeVisible()

    const box = (await simulate.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(390)
    await simulate.click()
    await expect(page.getByRole('heading', { name: 'Call simulation' })).toBeVisible()
  })

  test('asks before discarding the changes when going back to the step', async ({
    page,
    mockApi,
  }) => {
    await page.goto('./setup/inbound-routes')
    await page.getByRole('button', { name: /Edit route Main number/ }).click()
    const editor = page.getByRole('dialog', { name: 'Visual Plan' })
    await editNameOfMainMenu(page, 'Changed')

    await editor.getByRole('link', { name: 'Setup wizard' }).click()
    const modal = page.getByRole('dialog', { name: 'Unsaved changes' })
    await expect(
      modal.getByText('The changes to inbound route Main number will be lost.'),
    ).toBeVisible()
    await modal.getByRole('button', { name: 'Keep editing' }).click()
    await expect(page).toHaveURL(/\/setup\/inbound-routes\/editor/)

    await editor.getByRole('button', { name: 'Cancel' }).click()
    await modal.getByRole('button', { name: 'Discard changes' }).click()

    await expect(page).toHaveURL(/\/nethvoice\/setup\/inbound-routes$/)
    await expect(editor).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Edit route Main number/ })).toBeFocused()
    expect(mockApi.callsTo('POST', CHANGES)).toHaveLength(0)
  })

  test('keeps the editor on the inbound routes step after a reload', async ({ page }) => {
    await page.goto('./setup/inbound-routes/editor?route=0000000000%2F')
    const editor = page.getByRole('dialog', { name: 'Visual Plan' })
    await expect(editor.getByRole('heading', { name: 'Main number' })).toBeVisible()

    await page.reload()

    await expect(page).toHaveURL(/\/setup\/inbound-routes\/editor\?route=0000000000%2F$/)
    await expect(editor.getByRole('heading', { name: 'Main number' })).toBeVisible()
    await expect(page.getByText('Step 4/6')).toBeAttached()

    await editor.getByRole('link', { name: 'Inbound routes' }).click()
    await expect(page).toHaveURL(/\/nethvoice\/setup\/inbound-routes$/)
    await expect(page.getByRole('heading', { name: 'Inbound routes', level: 1 })).toBeVisible()
  })

  test('does not open the editor before the inbound routes step is reached', async ({
    page,
    mockApi,
  }) => {
    mockWizardState(mockApi, 2)
    mockApi
      .on('GET', `${REST_V2}/trunks`, v2Trunks([]))
      .on('GET', `${REST_V2}/providers`, v2Providers([]))
      .allowUnmockedCalls()

    await page.goto('./setup/inbound-routes/editor')

    await expect(page).toHaveURL(/\/nethvoice\/setup\/trunks/)
    await expect(page.getByRole('dialog', { name: 'Visual Plan' })).toHaveCount(0)
  })

  test('does not save once the setup was completed in another session', async ({
    page,
    mockApi,
  }) => {
    mockApi.allowUnmockedCalls()
    await page.goto('./setup/inbound-routes/editor?route=0000000000%2F')
    await editNameOfMainMenu(page, 'Too late')
    mockApi.on('GET', SETUP_PATH, v2({ setup: { step: 13, in_progress: false } }))

    await page
      .getByRole('dialog', { name: 'Visual Plan' })
      .getByRole('button', { name: 'Save' })
      .click()

    await expect(page).toHaveURL(/\/nethvoice\/dashboard$/)
    await expect(page.getByText('Setup already completed')).toBeVisible()
    await expect(page.getByRole('dialog', { name: 'Unsaved changes' })).toHaveCount(0)
    expect(mockApi.callsTo('POST', CHANGES)).toHaveLength(0)
  })

  test('opens and closes the editor without animation when motion is reduced', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('./setup/inbound-routes')
    await recordEditorTransition(page)

    await page.getByRole('button', { name: /Edit route Main number/ }).click()

    const editor = page.getByRole('dialog', { name: 'Visual Plan' })
    await expect(editor.getByRole('heading', { name: 'Main number' })).toBeVisible()
    expect(await editorTransition(page)).toMatch(/^none |^\S+ 0s$/)

    await editor.getByRole('button', { name: 'Cancel' }).click()
    await expect(editor).toHaveCount(0)
    await expect(page.getByTestId('visual-plan-backdrop')).toHaveCount(0)
  })
})

test.describe('setup wizard: outbound routes', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockWizardState(mockApi, 5)
    mockApi
      .on('GET', OUTBOUND, v2OutboundRoutes(ROUTES))
      .on('GET', TEMPLATES, v2OutboundRouteTemplates(DEFAULTS))
      .on('GET', LANGUAGE, v2PbxLanguage({ it: { default: true } }))
      .on('POST', CREATE_DEFAULTS, v2({ names: [] }, 201))
      .on('PUT', ROUTE_TRUNKS, v2())
      .on('GET', `${REST_V2}/trunks`, v2Trunks(TRUNKS))
      .on('GET', `${REST_V2}/providers`, v2Providers([]))
  })

  test('creates the default routes only when the admin asks for them', async ({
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
    await setCountry(page, 'it')

    await page.goto('./setup/outbound-routes')

    await expect(page.getByText('No outbound routes')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeEnabled()
    await expect(page.locator('main button.bg-primary-700')).toHaveText(['Next'])
    expect(mockApi.callsTo('POST', CREATE_DEFAULTS)).toHaveLength(0)

    await page.getByRole('button', { name: 'Create default routes' }).click()
    const modal = page.getByRole('dialog', { name: 'Create default routes' })
    await expect(modal.getByRole('combobox', { name: 'PBX country' })).toHaveValue('Italy')
    await modal.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(page.getByText('Calls within the country')).toBeVisible()
    expect(mockApi.callsTo('POST', CREATE_DEFAULTS)).toHaveLength(1)
    expect(mockApi.callsTo('POST', CREATE_DEFAULTS)[0].body).toEqual({
      locale: 'it',
      trunk_ids: [TWT.trunkid, VODAFONE.trunkid],
    })
  })

  test('does not create the default routes once the setup was completed in another session', async ({
    page,
    mockApi,
  }) => {
    mockApi.allowUnmockedCalls()
    mockApi.on('GET', OUTBOUND, v2OutboundRoutes([]))
    await setCountry(page, 'it')
    await page.goto('./setup/outbound-routes')

    await page.getByRole('button', { name: 'Create default routes' }).click()
    const modal = page.getByRole('dialog', { name: 'Create default routes' })
    await expect(modal.getByRole('combobox', { name: 'PBX country' })).toHaveValue('Italy')
    mockWizardState(mockApi, 13, false)
    await modal.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(page).toHaveURL(/\/nethvoice\/dashboard$/)
    await expect(page.getByText('Setup already completed')).toBeVisible()
    expect(mockApi.callsTo('POST', CREATE_DEFAULTS)).toHaveLength(0)
  })

  test('moves on without routes when the admin does not create them', async ({ page, mockApi }) => {
    await setCountry(page, 'it')
    mockSummary(mockApi).on('GET', INBOUND, v2InboundRoutes(INBOUND_ROUTES))
    mockApi.on('GET', OUTBOUND, v2OutboundRoutes([]))

    await page.goto('./setup/outbound-routes')

    await expect(page.getByText('No outbound routes')).toBeVisible()
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page).toHaveURL(/\/nethvoice\/setup\/summary$/)
    expect(mockApi.callsTo('POST', CREATE_DEFAULTS)).toHaveLength(0)
  })

  test('keeps the existing routes', async ({ page, mockApi }) => {
    await setCountry(page, 'en')
    mockSummary(mockApi).on('GET', INBOUND, v2InboundRoutes(INBOUND_ROUTES))

    await page.goto('./setup/outbound-routes')

    await expect(page.getByText('Step 5/6')).toBeVisible()
    await expect(page.getByText('Calls within the country')).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Filter routes' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Open the menu of route/ })).toHaveCount(0)

    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page).toHaveURL(/\/nethvoice\/setup\/summary$/)
    expect(mockApi.callsTo('POST', CREATE_DEFAULTS)).toHaveLength(0)
    expect(mockApi.callsTo('PUT', SETUP_PATH)[0].body).toEqual({
      step: 12,
    })
  })

  test('takes the country from the PBX when this browser does not remember it', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('GET', OUTBOUND, v2OutboundRoutes([]))

    await page.goto('./setup/outbound-routes')

    await expect(page.getByText('No outbound routes')).toBeVisible()
    await page.getByRole('button', { name: 'Create default routes' }).click()

    const modal = page.getByRole('dialog', { name: 'Create default routes' })
    await expect(modal.getByRole('combobox', { name: 'PBX country' })).toHaveValue('Italy')
    expect(mockApi.callsTo('POST', CREATE_DEFAULTS)).toHaveLength(0)
    expect(await page.evaluate(() => localStorage.getItem('nethvoiceSetupCountry'))).toBe('it')
  })

  test('reports a failure to create the default routes', async ({ page, mockApi }) => {
    mockApi
      .on('GET', OUTBOUND, v2OutboundRoutes([]))
      .on('POST', CREATE_DEFAULTS, v2Error(500, 'internal_error'))
    await setCountry(page, 'it')

    await page.goto('./setup/outbound-routes')
    await page.getByRole('button', { name: 'Create default routes' }).click()
    const modal = page.getByRole('dialog', { name: 'Create default routes' })
    await modal.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(modal.getByText('Cannot create default outbound routes')).toBeVisible()
    expect(mockApi.callsTo('POST', CREATE_DEFAULTS)).toHaveLength(1)
  })

  test('tells that outbound calls need a VoIP trunk', async ({ page, mockApi }) => {
    mockApi
      .on('GET', `${REST_V2}/trunks`, v2Trunks([]))
      .on('GET', OUTBOUND, v2OutboundRoutes(ROUTES.map((route) => ({ ...route, trunks: [] }))))
    await setCountry(page, 'it')
    await page.goto('./setup/outbound-routes')

    await expect(page.getByText('No VoIP trunks configured')).toBeVisible()
    await expect(
      page.getByText(
        'Outbound calls need at least one VoIP trunk. Create one in the VoIP tab of the Trunks step.',
      ),
    ).toBeVisible()
    const row = page
      .getByRole('grid', { name: 'Outbound routes' })
      .getByRole('row')
      .filter({ hasText: 'International' })
    await expect(row.getByRole('gridcell').nth(1)).toHaveText(/(^|priority)-$/)
    await expect(row.getByRole('button', { name: /Edit/ })).toBeDisabled()
    await expect(page.getByText('No trunks: calls cannot be placed')).toHaveCount(0)
  })

  test('tells that outbound calls need a VoIP trunk when there are only physical trunks', async ({
    page,
    mockApi,
  }) => {
    mockApi
      .on(
        'GET',
        `${REST_V2}/trunks`,
        v2Trunks([TRUNKS[0], { trunkid: 6, name: 'Patton_0b1cdd_isdn_0', tech: 'pjsip' }]),
      )
      .on('GET', OUTBOUND, v2OutboundRoutes(ROUTES.map((route) => ({ ...route, trunks: [] }))))
    await setCountry(page, 'it')
    await page.goto('./setup/outbound-routes')

    await expect(page.getByText('No VoIP trunks configured')).toBeVisible()
    await expect(
      page.getByRole('grid', { name: 'Outbound routes' }).getByRole('button', { name: /Edit/ }),
    ).toHaveCount(4)
    for (const button of await page.getByRole('button', { name: /^Edit / }).all()) {
      await expect(button).toBeDisabled()
    }
  })

  test('reorders the trunks with the keyboard', async ({ page, mockApi }) => {
    await setCountry(page, 'it')
    await page.goto('./setup/outbound-routes')

    await page.getByRole('button', { name: 'Edit National', exact: true }).click()

    const drawer = page.getByRole('dialog')
    const grip = drawer.getByRole('button', {
      name: 'Reorder TWT-0212345678, position 1 of 2. Use the up and down arrow keys to move it.',
    })
    await grip.focus()
    await page.keyboard.press('ArrowDown')
    await expect(
      drawer.getByRole('button', {
        name: 'Reorder TWT-0212345678, position 2 of 2. Use the up and down arrow keys to move it.',
      }),
    ).toBeFocused()
    await expect(drawer.getByText('TWT-0212345678 moved to position 2')).toBeAttached()
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Outbound route National has been updated.')).toBeVisible()
    const [call] = mockApi.callsTo('PUT', ROUTE_TRUNKS)
    expect(call.path).toBe(`${OUTBOUND}/1/trunks`)
    expect(call.body).toEqual({ trunk_ids: [VODAFONE.trunkid, TWT.trunkid] })
  })

  test('edits the trunks of a route from the wizard', async ({ page, mockApi }) => {
    await setCountry(page, 'it')
    await page.goto('./setup/outbound-routes')

    await page
      .getByRole('grid', { name: 'Outbound routes' })
      .getByRole('row')
      .filter({ hasText: 'International' })
      .getByRole('button', { name: /Edit/ })
      .click()

    await expect(page.getByText('No VoIP trunks configured')).toHaveCount(0)
    const drawer = page.getByRole('dialog')

    await drawer.getByRole('button', { name: 'Remove TWT-0212345678' }).click()
    await drawer.getByRole('button', { name: 'Save' }).click()
    await expect.poll(() => mockApi.callsTo('PUT', ROUTE_TRUNKS).length).toBe(1)
    await expect(drawer).toBeHidden()

    const [call] = mockApi.callsTo('PUT', ROUTE_TRUNKS)
    expect(call.path).toBe(`${OUTBOUND}/3/trunks`)
    expect(call.body).toEqual({ trunk_ids: [VODAFONE.trunkid] })
  })
})

test.describe('setup wizard: VoIP trunks in the outbound routes', () => {
  const TIM = { trunkid: 7, name: 'TIM-0114455667' }
  const BY_ID = new Map([TWT, VODAFONE, TIM, AGENT].map((trunk) => [trunk.trunkid, trunk]))

  let routes: typeof ROUTES

  const toRouteTrunks = (ids: number[]) =>
    ids.map((id) => BY_ID.get(id) ?? { trunkid: id, name: String(id) })

  const mockFlow = (mockApi: MockApi, trunks: typeof TRUNKS) => {
    routes = []
    mockTrunksApi(mockApi, { trunks })
    mockSummary(mockApi)
      .on('GET', `${REST_V2}/trunks`, v2Trunks(trunks))
      .on('GET', `${REST_V2}/gateways`, v2Gateways([]))
      .on('GET', INBOUND, v2InboundRoutes(INBOUND_ROUTES))
      .on('GET', TEMPLATES, v2OutboundRouteTemplates(DEFAULTS))
      .on('GET', OUTBOUND, () => v2OutboundRoutes(routes))
      .on('POST', CREATE_DEFAULTS, (request) => {
        const { locale, trunk_ids } = request.body as { locale: string; trunk_ids: number[] }

        routes = KINDS.map((kind, index) => ({
          route_id: index + 1,
          name: `${kind}_${locale}`,
          seq: index,
          trunks: toRouteTrunks(trunk_ids),
        }))
        return v2({ names: routes.map((route) => route.name) }, 201)
      })
      .on('PUT', ROUTE_TRUNKS, (request) => {
        const id = Number(request.path.split('/').at(-2))
        const { trunk_ids } = request.body as { trunk_ids: number[] }

        routes = routes.map((route) =>
          route.route_id === id ? { ...route, trunks: toRouteTrunks(trunk_ids) } : route,
        )
        return v2()
      })
  }

  const next = async (page: Page, path: string) => {
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/nethvoice/setup/${path}$`))
  }

  const previous = async (page: Page, path: string) => {
    await page.getByRole('button', { name: 'Previous', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/nethvoice/setup/${path}$`))
  }

  const trunkPriority = (page: Page, route: string) =>
    page
      .getByRole('grid', { name: 'Outbound routes' })
      .getByRole('row')
      .filter({ hasText: route })
      .getByRole('gridcell')
      .nth(1)

  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockWizardState(mockApi, 3)
  })

  test('puts the VoIP trunks in every default route and keeps the edits on Previous and Next', async ({
    page,
    mockApi,
  }) => {
    mockFlow(mockApi, TRUNKS)
    await setCountry(page, 'it')
    await page.goto('./setup/trunks')

    await next(page, 'inbound-routes')
    expect(mockApi.callsTo('POST', CREATE_DEFAULTS).map((call) => call.body)).toEqual([
      { locale: 'it', trunk_ids: [TWT.trunkid, VODAFONE.trunkid] },
    ])
    await next(page, 'outbound-routes')

    await expect(page.getByText('No VoIP trunks configured')).toHaveCount(0)
    for (const route of ['National', 'Cellphone', 'International', 'Toll']) {
      await expect(trunkPriority(page, route).getByRole('listitem')).toHaveText([
        /TWT-0212345678/,
        /Vodafone-0698765432/,
      ])
    }

    await page.getByRole('button', { name: 'Edit National', exact: true }).click()
    const drawer = page.getByRole('dialog')
    await drawer.getByRole('button', { name: 'Remove TWT-0212345678' }).click()
    await drawer.getByRole('button', { name: 'Save' }).click()
    await expect(drawer).toBeHidden()
    await expect(trunkPriority(page, 'National').getByRole('listitem')).toHaveText([
      /Vodafone-0698765432/,
    ])

    await next(page, 'summary')
    await expect(page.getByText('No outbound route has trunks')).toHaveCount(0)
    await expect(page.getByText('Some outbound routes have no trunks')).toHaveCount(0)
    await expect(page.getByText('No trunks can be used')).toHaveCount(0)

    await previous(page, 'outbound-routes')
    await previous(page, 'inbound-routes')
    await previous(page, 'trunks')
    await next(page, 'inbound-routes')
    expect(mockApi.callsTo('POST', CREATE_DEFAULTS)).toHaveLength(1)
    expect(mockApi.callsTo('PUT', ROUTE_TRUNKS)).toHaveLength(1)

    await previous(page, 'trunks')
    mockApi.on('GET', `${REST_V2}/trunks`, v2Trunks([...TRUNKS, { ...TIM, tech: 'pjsip' }]))
    await next(page, 'inbound-routes')
    expect(mockApi.callsTo('POST', CREATE_DEFAULTS)).toHaveLength(1)
    expect(
      mockApi
        .callsTo('PUT', ROUTE_TRUNKS)
        .slice(1)
        .map((call) => [call.path, call.body]),
    ).toEqual([
      [`${OUTBOUND}/1/trunks`, { trunk_ids: [VODAFONE.trunkid, TIM.trunkid] }],
      [`${OUTBOUND}/2/trunks`, { trunk_ids: [TWT.trunkid, VODAFONE.trunkid, TIM.trunkid] }],
      [`${OUTBOUND}/3/trunks`, { trunk_ids: [TWT.trunkid, VODAFONE.trunkid, TIM.trunkid] }],
      [`${OUTBOUND}/4/trunks`, { trunk_ids: [TWT.trunkid, VODAFONE.trunkid, TIM.trunkid] }],
    ])
  })

  test('creates the default routes without trunks and tells that a VoIP trunk is needed', async ({
    page,
    mockApi,
  }) => {
    mockFlow(mockApi, [{ ...AGENT, tech: 'pjsip', provider: 'satellite-agent' }])
    await setCountry(page, 'it')
    await page.goto('./setup/trunks')

    await next(page, 'inbound-routes')
    expect(mockApi.callsTo('POST', CREATE_DEFAULTS).map((call) => call.body)).toEqual([
      { locale: 'it', trunk_ids: [] },
    ])
    await next(page, 'outbound-routes')

    await expect(page.getByText('No VoIP trunks configured')).toBeVisible()
    await expect(
      page.getByText(
        'Outbound calls need at least one VoIP trunk. Create one in the VoIP tab of the Trunks step.',
      ),
    ).toBeVisible()
    for (const route of ['National', 'Cellphone', 'International', 'Toll']) {
      await expect(trunkPriority(page, route)).toHaveText(/(^|priority)-$/)
    }
    await expect(page.getByText('No trunks: calls cannot be placed')).toHaveCount(0)

    await next(page, 'summary')
    await expect(page.getByText('No trunks can be used')).toBeVisible()
    await expect(page.getByText('No outbound route has trunks')).toHaveCount(0)

    await previous(page, 'outbound-routes')
    await previous(page, 'inbound-routes')
    await previous(page, 'trunks')
    await next(page, 'inbound-routes')
    expect(mockApi.callsTo('POST', CREATE_DEFAULTS)).toHaveLength(1)
    expect(mockApi.callsTo('PUT', ROUTE_TRUNKS)).toHaveLength(0)
  })

  test('adds the VoIP trunks created later when the outbound routes step opens again', async ({
    page,
    mockApi,
  }) => {
    mockFlow(mockApi, TRUNKS)
    await setCountry(page, 'it')
    await page.goto('./setup/trunks')
    await next(page, 'inbound-routes')
    await next(page, 'outbound-routes')
    expect(mockApi.callsTo('PUT', ROUTE_TRUNKS)).toHaveLength(0)

    mockApi.on('GET', `${REST_V2}/trunks`, v2Trunks([...TRUNKS, { ...TIM, tech: 'pjsip' }]))
    await page.goBack()
    await page.goBack()
    await expect(page).toHaveURL(/\/nethvoice\/setup\/trunks$/)
    await page.goForward()
    await page.goForward()
    await expect(page).toHaveURL(/\/nethvoice\/setup\/outbound-routes$/)

    await expect(trunkPriority(page, 'Toll').getByRole('listitem')).toHaveText([
      /TWT-0212345678/,
      /Vodafone-0698765432/,
      /TIM-0114455667/,
    ])
    expect(mockApi.callsTo('PUT', ROUTE_TRUNKS)).toHaveLength(4)

    routes = routes.map((route) => ({ ...route, trunks: toRouteTrunks([TIM.trunkid]) }))
    await page.reload()
    await expect(trunkPriority(page, 'Toll').getByRole('listitem')).toHaveText([/TIM-0114455667/])
    expect(mockApi.callsTo('PUT', ROUTE_TRUNKS)).toHaveLength(4)
  })

  test('stays on the trunks step when the routes cannot be prepared', async ({ page, mockApi }) => {
    mockFlow(mockApi, TRUNKS)
    mockApi.on('POST', CREATE_DEFAULTS, v2Error(500, 'internal_error'))
    await setCountry(page, 'it')
    await page.goto('./setup/trunks')

    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page.getByText('Cannot save the setup progress')).toBeVisible()
    await expect(page).toHaveURL(/\/nethvoice\/setup\/trunks$/)
    expect(mockApi.callsTo('PUT', SETUP_PATH)).toHaveLength(0)
  })
})
