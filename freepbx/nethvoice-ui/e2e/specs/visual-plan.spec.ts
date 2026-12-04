//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { expect, mockPermissions, REST_V2, test, v2, v2Error } from '../fixtures/mockApi'
import { expectReadableDetails } from '../fixtures/readOnlyDetails'
import { nodesOutside, VISUAL_PLAN } from './visual-plan-data'

const PLAN = `${REST_V2}/visual-plan`
const CHANGES = `${PLAN}/changes`
const LAYOUT = `${PLAN}/layout`
const INBOUND = `${REST_V2}/inbound-routes`
const RECORDINGS = `${REST_V2}/recordings`

const plan = (data: unknown) => v2({ visual_plan: data })

const noInboundRoutes = () => v2({ routes: [], destinations: [] })

test.describe('visual plan', () => {
  test.beforeEach(async ({ signedIn, mockApi }) => {
    void signedIn
    mockApi.on('GET', PLAN, plan(VISUAL_PLAN))
    mockApi.on('PUT', LAYOUT, v2())
  })

  test('draws the call flow of an inbound route', async ({ page }) => {
    await page.goto('./routes/visual-plan?route=0000000000%2F')

    const canvas = page.locator('.vue-flow')
    await expect(canvas.getByText('Office hours')).toBeVisible()
    await expect(canvas.getByText('Main menu')).toBeVisible()
    await expect(canvas.getByText('Sales (401)')).toBeVisible()
    await expect(canvas.getByText('Support (600)')).toBeVisible()
    await expect(canvas.getByText('Alice Fox (201)')).toBeVisible()
    await expect(canvas.locator('.vue-flow__edge')).toHaveCount(8)
    await expect(page.getByRole('button', { name: 'Save' })).toBeEnabled()
    await expect(
      page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('listitem'),
    ).toHaveText(['Dialplan', 'Inbound routes', 'Main number'])
    await expect(
      page
        .getByRole('navigation', { name: 'Breadcrumb' })
        .getByRole('link', { name: 'Dialplan', exact: true }),
    ).toHaveAttribute('href', /\/routes\/inbound$/)
  })

  test('opens with the whole flow in view on a laptop screen', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('./routes/visual-plan?route=0000000000%2F')

    const canvas = page.locator('.vue-flow')
    await expect(canvas.getByText('Alice Fox (201)')).toBeVisible()
    await expect(canvas.locator('.vue-flow__node')).toHaveCount(9)
    await expect.poll(() => nodesOutside(canvas)).toEqual([])
  })

  test('goes back to the list when saving without changes', async ({ page, mockApi }) => {
    mockApi.on('GET', INBOUND, noInboundRoutes())
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    await expect(page.locator('.vue-flow').getByText('Main menu')).toBeVisible()

    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page).toHaveURL(/\/routes\/inbound$/)
    await page.waitForTimeout(700)
    expect(await page.getByText('Inbound route updated').count()).toBe(0)
    expect(mockApi.callsTo('POST', CHANGES)).toHaveLength(0)
  })

  test('opens a route without caller number by its DID and goes back to the list', async ({
    page,
    mockApi,
  }) => {
    mockApi.on(
      'GET',
      INBOUND,
      v2({
        routes: [{ did: '0000000000', cid: '', description: 'Main number', destination: '' }],
        destinations: [],
      }),
    )
    await page.goto('./routes/inbound')
    await page.getByRole('button', { name: /route Main number in the Visual Plan/ }).click()
    await expect(page).toHaveURL(/\/routes\/visual-plan\?route=0000000000$/)
    await expect(page.locator('.vue-flow').getByText('Main menu')).toBeVisible()

    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page).toHaveURL(/\/routes\/inbound$/)
    await page.goBack()
    await expect(page).not.toHaveURL(/visual-plan/)
    await expect(page.locator('.vue-flow')).toHaveCount(0)
  })

  test('does not reopen the editor with Back after discarding the changes', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('GET', INBOUND, noInboundRoutes())
    await page.goto('./routes/inbound')
    await page.goto('./routes/visual-plan?route=0000000000')
    await page.locator('.vue-flow').getByText('Main menu').click()
    await page
      .getByRole('complementary', { name: 'Properties' })
      .getByLabel('Name', { exact: true })
      .fill('X')

    await page.getByRole('button', { name: 'Cancel' }).click()
    const modal = page.getByRole('dialog', { name: 'Unsaved changes' })
    await expect(modal.getByRole('button', { name: 'Keep editing' })).toBeVisible()
    await modal.getByRole('button', { name: 'Discard changes' }).click()
    await expect(page).toHaveURL(/\/routes\/inbound$/)
    await page.goBack()
    await expect(page.locator('.vue-flow')).toHaveCount(0)
    expect(mockApi.callsTo('POST', CHANGES)).toHaveLength(0)
  })

  test('keeps every action of the header reachable on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    await expect(page.locator('.vue-flow').getByText('Main menu')).toBeAttached()

    for (const name of ['Download image', 'Add to flow', 'Simulate call']) {
      const box = (await page.getByRole('button', { name }).boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(390)
    }
    await page.getByRole('button', { name: 'Simulate call' }).click()
    await expect(page.getByRole('heading', { name: 'Call simulation' })).toBeVisible()
  })

  test('stays on the page with Escape when nothing is selected', async ({ page }) => {
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    await expect(page.locator('.vue-flow').getByText('Main menu')).toBeVisible()

    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    await expect(page).toHaveURL(/\/routes\/visual-plan/)
  })

  test('reports the layout as not saved when the saved route cannot be read again', async ({
    page,
    mockApi,
  }) => {
    let saved = false
    mockApi.on('POST', CHANGES, () => {
      saved = true
      return v2({ refs: { 'new-1': '0721999/' } })
    })
    mockApi.on('GET', PLAN, () => (saved ? v2Error(500, 'internal_error') : plan(VISUAL_PLAN)))
    mockApi.on('GET', INBOUND, noInboundRoutes())
    await page.goto('./routes/visual-plan')
    const inspector = page.getByRole('complementary', { name: 'Properties' })
    await inspector.getByLabel('Name', { exact: true }).fill('Holiday line')
    await inspector.getByLabel('DID number').fill('0721999')
    await inspector.getByRole('combobox', { name: 'Destination', exact: true }).click()
    await page.getByRole('option', { name: /Office hours/ }).click()

    await page.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(page).toHaveURL(/\/routes\/inbound$/)
    await expect(page.getByText('Cannot save layout')).toBeVisible()
    await expect(page.getByText('Inbound route created')).toBeVisible()
    expect(mockApi.callsTo('POST', CHANGES)).toHaveLength(1)
    expect(mockApi.callsTo('PUT', LAYOUT)).toHaveLength(0)
  })

  test('lists the items of the flow in the Existing tab', async ({ page }) => {
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    const palette = page.getByRole('complementary', { name: 'Items' })
    await palette.getByRole('button', { name: 'Existing', exact: true }).click()

    await expect(palette.getByRole('button', { name: 'Main menu' })).toBeVisible()
    await expect(palette.getByRole('button', { name: 'Sales (401)' })).toBeVisible()
    await expect(palette.getByRole('button', { name: 'Main number' })).toHaveCount(0)

    await palette.getByRole('button', { name: 'Sales (401)' }).click()
    const inspector = page.getByRole('complementary', { name: 'Properties' })
    await expect(inspector.getByRole('heading', { name: 'Sales (401)' })).toBeVisible()
  })

  test('edits a node and saves only what changed', async ({ page, mockApi }) => {
    mockApi.on('POST', CHANGES, v2({ refs: { '4': '4' } }))
    mockApi.on('GET', INBOUND, noInboundRoutes())
    await page.goto('./routes/visual-plan?route=0000000000%2F')

    await page.locator('.vue-flow').getByText('Main menu').click()
    const inspector = page.getByRole('complementary', { name: 'Properties' })
    await inspector.getByLabel('Name', { exact: true }).fill('Reception menu')
    await expect(page.getByText('Unsaved changes')).toHaveCount(0)

    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Inbound route updated')).toBeVisible()
    await expect(page).toHaveURL(/\/routes\/inbound$/)

    const [call] = mockApi.callsTo('POST', CHANGES)
    expect(call?.body).toEqual({
      changes: [
        {
          type: 'ivr',
          ref: '4',
          is_new: false,
          data: {
            id: 4,
            name: 'Reception menu',
            description: 'Sales or support',
            announcement: 3,
            direct_dial: true,
            invalid_destination: 'app-blackhole,hangup,1',
            timeout_destination: '',
            entries: [
              { selection: '1', destination: 'ext-queues,401,1' },
              { selection: '2', destination: 'ext-group,600,1' },
            ],
          },
        },
      ],
    })
  })

  test('creates a new route with a new announcement', async ({ page, mockApi }) => {
    mockApi.on('POST', CHANGES, v2({ refs: { 'new-1': '0721999/', 'new-2': '9' } }))
    mockApi.on('GET', INBOUND, noInboundRoutes())
    await page.goto('./routes/visual-plan')
    await expect(page.getByRole('heading', { name: 'Create inbound route' })).toBeVisible()

    const inspector = page.getByRole('complementary', { name: 'Properties' })
    await expect(inspector.getByText('Inbound route')).toBeVisible()
    await inspector.getByLabel('Name', { exact: true }).fill('Holiday line')
    await inspector.getByLabel('DID number').fill('0721999')

    await page
      .getByRole('complementary', { name: 'Items' })
      .getByRole('button', { name: 'Announcement' })
      .click()
    await inspector.getByLabel('Name', { exact: true }).fill('Holiday')
    await inspector.getByRole('button', { name: /^Recording/ }).click()
    await page.getByRole('option', { name: /closed/ }).click()

    await page.getByRole('button', { name: 'Fit to screen' }).click()
    await page.locator('.vue-flow').getByText('Holiday line').click()
    await inspector.getByRole('combobox', { name: 'Destination', exact: true }).click()
    await page.getByRole('option', { name: /Holiday/ }).click()

    await expect(page.getByText(/error/)).toHaveCount(0)
    await page.getByRole('button', { name: 'Create' }).click()
    await expect(page.getByText('Inbound route created')).toBeVisible()

    const [call] = mockApi.callsTo('POST', CHANGES)
    expect(call?.body).toEqual({
      changes: [
        {
          type: 'inbound_route',
          ref: 'new-1',
          is_new: true,
          data: {
            extension: '0721999',
            cidnum: '',
            description: 'Holiday line',
            alertinfo: '',
            grppre: '',
            destination: 'new:new-2',
          },
        },
        {
          type: 'announcement',
          ref: 'new-2',
          is_new: true,
          data: { id: null, description: 'Holiday', recording: 5, destination: '' },
        },
      ],
    })
  })

  test('shows the errors returned by the server', async ({ page, mockApi }) => {
    mockApi.on('POST', CHANGES, {
      status: 400,
      json: {
        code: 400,
        message: 'validation failed',
        data: {
          type: 'validation_error',
          errors: [{ key: 'name', message: 'required', ref: '4', object_type: 'ivr' }],
        },
      },
    })
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    await page.locator('.vue-flow').getByText('Main menu').click()
    await page
      .getByRole('complementary', { name: 'Properties' })
      .getByLabel(/^Description/)
      .fill('Changed')
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Cannot save call flow')).toBeVisible()
    await expect(page.getByText('Required')).toBeVisible()
  })

  test('finds an item and opens it', async ({ page }) => {
    await page.goto('./routes/visual-plan?route=0000000000%2F')

    await page.getByRole('combobox', { name: 'Find in flow' }).fill('401')
    await expect(page.getByText('1 item found')).toBeVisible()
    await page.getByRole('option', { name: /Sales \(401\)/ }).click()

    const inspector = page.getByRole('complementary', { name: 'Properties' })
    await expect(inspector.getByRole('heading', { name: 'Sales (401)' })).toBeVisible()
  })

  test('adds a connected item by dropping a destination on the canvas', async ({ page }) => {
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    const canvas = page.locator('.vue-flow')
    await expect(canvas.locator('.vue-flow__edge')).toHaveCount(8)

    const handle = canvas.locator('.vue-flow__handle[data-handleid="timeoutDestination"]')
    const box = await handle.boundingBox()
    if (!box) throw new Error('missing handle')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x - 300, box.y + 170, { steps: 10 })
    await page.mouse.up()

    await page
      .getByRole('dialog', { name: 'Add and connect' })
      .getByRole('option', { name: 'Announcement' })
      .click()
    await expect(canvas.locator('.vue-flow__edge')).toHaveCount(9)
    await expect(
      page
        .getByRole('complementary', { name: 'Properties' })
        .getByText('Announcement', { exact: true })
        .first(),
    ).toBeVisible()
  })

  test('connects a new item dragged next to a free destination', async ({ page }) => {
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    const canvas = page.locator('.vue-flow')

    await page
      .getByRole('complementary', { name: 'Items' })
      .getByRole('button', { name: 'Conference' })
      .click()
    await page.keyboard.press('Escape')
    const handle = await canvas
      .locator('.vue-flow__handle[data-handleid="timeoutDestination"]')
      .boundingBox()
    const card = await canvas
      .locator('.vue-flow__node')
      .filter({ hasText: 'Conference' })
      .boundingBox()
    if (!handle || !card) throw new Error('missing elements')

    await page.mouse.move(card.x + card.width / 2, card.y + 20)
    await page.mouse.down()
    await page.mouse.move(handle.x + 60 + card.width / 2, handle.y + 20, { steps: 15 })
    await page.mouse.up()

    await expect(canvas.locator('.vue-flow__edge')).toHaveCount(9)
  })

  test('selects an area and arranges or removes the selected items', async ({ page }) => {
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    const canvas = page.locator('.vue-flow')
    const pane = await canvas.boundingBox()
    const first = await canvas
      .locator('.vue-flow__node')
      .filter({ hasText: 'Sales (401)' })
      .boundingBox()
    const last = await canvas
      .locator('.vue-flow__node')
      .filter({ hasText: 'Support (600)' })
      .boundingBox()
    if (!pane || !first || !last) throw new Error('missing elements')

    await page.getByRole('button', { name: 'Select an area (V)' }).click()
    await page.mouse.move(first.x - 8, first.y - 8)
    await page.mouse.down()
    await page.mouse.move(last.x + last.width + 8, last.y + last.height + 4, { steps: 10 })
    await expect(page.locator('.vue-flow__selection')).toBeVisible()
    await page.mouse.up()

    const panel = page.getByRole('complementary', { name: 'Properties' })
    await expect(panel.getByRole('heading', { name: '2 items' })).toBeVisible()
    await page.keyboard.press('Delete')
    await expect(canvas.getByText('Sales (401)')).toHaveCount(0)
    await expect(canvas.getByText('Support (600)')).toHaveCount(0)

    await page.keyboard.press('Control+z')
    await expect(canvas.getByText('Sales (401)')).toBeVisible()
    await expect(panel.getByRole('heading', { name: '2 items' })).toBeVisible()
    await panel.getByRole('button', { name: 'Align top' }).click()
    await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled()
  })

  test('moves the canvas by dragging and selects an area with Shift', async ({ page }) => {
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    const canvas = page.locator('.vue-flow')
    const viewport = canvas.locator('.vue-flow__transformationpane')
    await expect(canvas.getByText('Main menu')).toBeVisible()
    const box = await canvas.boundingBox()
    if (!box) throw new Error('missing canvas')
    const before = await viewport.getAttribute('style')

    await page.mouse.move(box.x + 40, box.y + 40)
    await page.mouse.down()
    await page.mouse.move(box.x + 140, box.y + 90, { steps: 8 })
    await page.mouse.up()
    expect(await viewport.getAttribute('style')).not.toBe(before)
    await expect(page.getByRole('complementary', { name: 'Properties' })).toHaveCount(0)

    const sales = await canvas
      .locator('.vue-flow__node')
      .filter({ hasText: 'Sales (401)' })
      .boundingBox()
    if (!sales) throw new Error('missing node')
    await page.keyboard.down('Shift')
    await page.mouse.move(sales.x - 8, sales.y - 8)
    await page.mouse.down()
    await page.mouse.move(sales.x + sales.width + 8, sales.y + sales.height - 10, { steps: 8 })
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await expect(
      page
        .getByRole('complementary', { name: 'Properties' })
        .getByRole('heading', { name: 'Sales (401)' }),
    ).toBeVisible()
  })

  test('drags the selected items together', async ({ page }) => {
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    const canvas = page.locator('.vue-flow')
    const sales = canvas.locator('.vue-flow__node').filter({ hasText: 'Sales (401)' })
    const support = canvas.locator('.vue-flow__node').filter({ hasText: 'Support (600)' })
    await sales.click()
    await page.getByRole('button', { name: 'Fit to screen' }).click()
    await support.click({ modifiers: ['Control'] })
    await page.getByRole('button', { name: 'Fit to screen' }).click()
    await expect(
      page
        .getByRole('complementary', { name: 'Properties' })
        .getByRole('heading', { name: '2 items' }),
    ).toBeVisible()
    const before = await support.boundingBox()
    const grab = await sales.boundingBox()
    if (!before || !grab) throw new Error('missing nodes')

    await page.mouse.move(grab.x + 30, grab.y + 15)
    await page.mouse.down()
    await page.mouse.move(grab.x + 30, grab.y + 115, { steps: 8 })
    await page.mouse.up()

    const after = await support.boundingBox()
    expect(after && after.y - before.y).toBeGreaterThan(50)
  })

  test('collapses and expands a branch', async ({ page }) => {
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    const canvas = page.locator('.vue-flow')

    await canvas
      .locator('.vue-flow__node')
      .filter({ hasText: 'Main menu' })
      .getByRole('button', { name: 'Collapse branch' })
      .click()
    await expect(canvas.getByText('Sales (401)')).toHaveCount(0)
    await expect(canvas.getByText('Alice Fox (201)')).toHaveCount(0)

    await canvas.getByRole('button', { name: '4 hidden items' }).click()
    await expect(canvas.getByText('Sales (401)')).toBeVisible()
  })

  test('simulates a call through the flow', async ({ page }) => {
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    await page.getByRole('button', { name: 'Simulate call' }).click()

    const panel = page.getByRole('complementary', { name: 'Call simulation' })
    await panel.getByLabel('Date').fill('18/11/2026')
    await panel.getByLabel('Time', { exact: true }).fill('10:30')
    await expect(panel.getByText('The time matches the time group')).toBeVisible()

    await panel.getByRole('button', { name: /^Digit pressed/ }).click()
    await page.getByRole('option', { name: 'Digit 1' }).click()
    await expect(panel.getByText('Call answered')).toBeVisible()
    await expect(panel.getByText('The call is answered by Queue Sales (401).')).toBeVisible()

    await panel.getByRole('button', { name: /^Call result/ }).click()
    await page.getByRole('option', { name: 'No answer' }).click()
    await expect(
      panel.getByText('The caller leaves a message in the voicemail box of Alice Fox (201).'),
    ).toBeVisible()

    await panel.getByLabel('Date').fill('21/11/2026')
    await expect(panel.getByText("The time doesn't match the time group")).toBeVisible()
    await expect(panel.getByText('Terminate call Hang up ends the call.')).toBeVisible()

    await panel.getByRole('heading', { name: 'Call path' }).click()
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
  })

  test('downloads the flow as an image', async ({ page }) => {
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    await expect(page.locator('.vue-flow').getByText('Main menu')).toBeVisible()

    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download image' }).click()
    expect((await download).suggestedFilename()).toBe('inbound-route-0000000000.png')
    await expect(page.getByText('Image downloaded')).toBeVisible()
  })

  test('asks before leaving with unsaved changes', async ({ page, mockApi }) => {
    mockApi.on('GET', INBOUND, noInboundRoutes())
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    await page.locator('.vue-flow').getByText('Main menu').click()
    await page
      .getByRole('complementary', { name: 'Properties' })
      .getByLabel('Name', { exact: true })
      .fill('X')

    await page.getByRole('button', { name: 'Cancel' }).click()
    const modal = page.getByRole('dialog', { name: 'Unsaved changes' })
    await expect(modal.getByText(/The changes to inbound route .* will be lost/)).toBeVisible()
    await modal.getByRole('button', { name: 'Keep editing' }).click()
    await expect(page).toHaveURL(/visual-plan/)

    await page.getByRole('link', { name: 'Inbound routes' }).click()
    await page.getByRole('button', { name: 'Discard changes', exact: true }).click()
    await expect(page).toHaveURL(/\/routes\/inbound$/)
  })

  test('saves once when the shortcut is pressed twice', async ({ page, mockApi }) => {
    let release: () => void = () => undefined
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    mockApi.on('POST', CHANGES, async () => {
      await pending
      return v2({ refs: { '4': '4' } })
    })
    mockApi.on('GET', INBOUND, noInboundRoutes())
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    await page.locator('.vue-flow').getByText('Main menu').click()
    await page
      .getByRole('complementary', { name: 'Properties' })
      .getByLabel('Name', { exact: true })
      .fill('Twice')

    await page.keyboard.press('Control+s')
    await page.keyboard.press('Control+s')
    release()
    await expect(page.getByText('Inbound route updated')).toBeVisible()
    expect(mockApi.callsTo('POST', CHANGES)).toHaveLength(1)
  })

  test('shows a server error and keeps the changes', async ({ page, mockApi }) => {
    mockApi.on('POST', CHANGES, v2Error(500, 'internal_error'))
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    await page.locator('.vue-flow').getByText('Main menu').click()
    await page
      .getByRole('complementary', { name: 'Properties' })
      .getByLabel('Name', { exact: true })
      .fill('Broken')
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Cannot save call flow')).toBeVisible()
    await expect(page.locator('.vue-flow').getByText('Broken')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Save' })).toBeEnabled()
    await expect(page.getByText('Unsaved changes')).toHaveCount(0)
  })

  test('does not save when some data could not be loaded', async ({ page, mockApi }) => {
    mockApi.on('GET', PLAN, plan({ ...VISUAL_PLAN, unavailable: ['queues', 'ring_groups'] }))
    await page.goto('./routes/visual-plan?route=0000000000%2F')

    await expect(page.getByText('Cannot load some data')).toBeVisible()
    await expect(page.getByText(/Missing: Queue, Ring group\./)).toBeVisible()
    await page.locator('.vue-flow').getByText('Main menu').click()
    await page
      .getByRole('complementary', { name: 'Properties' })
      .getByLabel('Name', { exact: true })
      .fill('X')
    await expect(page.getByRole('button', { name: 'Save' })).toBeEnabled()
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(
      page.getByText('Some data could not be loaded. Reload it, then save again.'),
    ).toBeVisible()
    await expect(page).toHaveURL(/visual-plan/)
    expect(mockApi.callsTo('POST', CHANGES)).toHaveLength(0)
  })

  test('reports a load error and retries', async ({ page, mockApi }) => {
    let failing = true
    mockApi.on('GET', PLAN, () => (failing ? v2Error(500, 'internal_error') : plan(VISUAL_PLAN)))
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    await expect(page.getByText('Cannot load call flow')).toBeVisible()

    failing = false
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(page.locator('.vue-flow').getByText('Main menu')).toBeVisible()
  })

  test('uploads a recording and selects it', async ({ page, mockApi }) => {
    mockApi.on(
      'POST',
      RECORDINGS,
      v2({ recording: { id: 12, name: 'holiday', description: '' } }, 201),
    )
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    await page.locator('.vue-flow').getByText('Closed').click()
    const inspector = page.getByRole('complementary', { name: 'Properties' })
    await inspector.getByRole('button', { name: 'Upload recording' }).click()

    const modal = page.getByRole('dialog', { name: 'Upload recording' })
    await modal.locator('input[type="file"]').setInputFiles({
      name: 'holiday.wav',
      mimeType: 'audio/wav',
      buffer: Buffer.from('RIFF0000WAVEfmt '),
    })
    await expect(modal.getByLabel('Recording name')).toHaveValue('holiday')
    await modal.getByRole('button', { name: 'Upload' }).click()

    await expect(inspector.getByRole('button', { name: /^Recording/ })).toContainText('holiday')
    expect(mockApi.callsTo('POST', RECORDINGS)).toHaveLength(1)
  })

  test('inserts an item dropped on a link', async ({ page }) => {
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    const canvas = page.locator('.vue-flow')
    await expect(canvas.locator('.vue-flow__edge')).toHaveCount(8)

    await page
      .getByRole('complementary', { name: 'Items' })
      .getByRole('button', { name: 'Set caller ID' })
      .click()
    await page.keyboard.press('Escape')
    const from = await canvas
      .locator('.vue-flow__node')
      .filter({ hasText: 'Inbound route' })
      .locator('.vue-flow__handle[data-handleid="destination"]')
      .boundingBox()
    const to = await canvas
      .locator('.vue-flow__node')
      .filter({ hasText: 'Office hours' })
      .locator('.vue-flow__handle[data-handleid="in"]')
      .boundingBox()
    const card = await canvas
      .locator('.vue-flow__node')
      .filter({ hasText: 'Set caller ID' })
      .boundingBox()
    if (!from || !to || !card) throw new Error('missing elements')

    await page.mouse.move(card.x + card.width / 2, card.y + 20)
    await page.mouse.down()
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2 - card.height / 2 + 20, {
      steps: 20,
    })
    await page.mouse.up()

    await expect(canvas.locator('.vue-flow__edge')).toHaveCount(9)
  })

  test('guides to the errors when saving', async ({ page, mockApi }) => {
    await page.goto('./routes/visual-plan')
    await expect(page.getByRole('complementary', { name: 'Properties' })).toBeVisible()
    await expect(page.getByRole('button', { name: /error/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Create' }).click()

    await expect(page.getByRole('button', { name: /2 errors/ })).toBeVisible()
    await expect(page.getByText('Enter a name')).toBeVisible()
    expect(mockApi.callsTo('POST', CHANGES)).toHaveLength(0)
  })

  test('saves only the layout when only positions changed', async ({ page, mockApi }) => {
    mockApi.on('GET', INBOUND, noInboundRoutes())
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    const card = await page.locator('.vue-flow__node').filter({ hasText: 'Closed' }).boundingBox()
    if (!card) throw new Error('missing node')
    await page.mouse.move(card.x + 40, card.y + 15)
    await page.mouse.down()
    await page.mouse.move(card.x + 40, card.y + 200, { steps: 8 })
    await page.mouse.up()

    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Inbound route updated')).toBeVisible()
    expect(mockApi.callsTo('POST', CHANGES)).toHaveLength(0)
    const [call] = mockApi.callsTo('PUT', LAYOUT)
    expect(call?.body).toMatchObject({ route: '0000000000/', positions: expect.any(Object) })
  })

  test('sends a destination to an existing item that is not in the flow', async ({
    page,
    mockApi,
  }) => {
    mockApi.on(
      'GET',
      PLAN,
      plan({
        ...VISUAL_PLAN,
        ring_groups: [
          ...VISUAL_PLAN.ring_groups,
          {
            id: '601',
            description: 'Hotline',
            members: ['201'],
            strategy: 'ringall',
            ring_time: 20,
            destination: '',
          },
        ],
      }),
    )
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    await page.locator('.vue-flow').getByText('Closed').click()
    const inspector = page.getByRole('complementary', { name: 'Properties' })
    await inspector.getByRole('combobox', { name: 'Destination', exact: true }).click()
    await page.getByRole('option', { name: /Hotline \(601\)/ }).click()

    await expect(page.locator('.vue-flow').getByText('Hotline (601)')).toBeVisible()
    await expect(page.locator('.vue-flow .vue-flow__edge')).toHaveCount(8)
  })

  test('connects a destination dropped on the body of an item', async ({ page }) => {
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    const canvas = page.locator('.vue-flow')
    await expect(canvas.locator('.vue-flow__edge')).toHaveCount(8)
    const handle = await canvas
      .locator('.vue-flow__handle[data-handleid="timeoutDestination"]')
      .boundingBox()
    const card = await canvas.locator('.vue-flow__node').filter({ hasText: 'Closed' }).boundingBox()
    if (!handle || !card) throw new Error('missing elements')

    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
    await page.mouse.down()
    await page.mouse.move(card.x + card.width / 2, card.y + 25, { steps: 12 })
    await page.mouse.up()

    await expect(canvas.locator('.vue-flow__edge')).toHaveCount(9)
  })

  test('is read only for a read-only routes administrator', async ({ page, mockApi }) => {
    mockPermissions(mockApi, ['routes'], 'viewer', ['routes'])
    await page.goto('./routes/visual-plan?route=0000000000%2F')

    await expect(page.locator('.vue-flow').getByText('Main menu')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0)
    await expect(page.getByRole('complementary', { name: 'Items' })).toHaveCount(0)
    await expect(page.getByText('Read-only access')).toBeVisible()
  })

  test('shows the values of an item read only under a single notice', async ({ page, mockApi }) => {
    mockPermissions(mockApi, ['routes'], 'viewer', ['routes'])
    mockApi.on('GET', INBOUND, noInboundRoutes())
    await page.goto('./routes/visual-plan?route=0000000000%2F')
    await page.locator('.vue-flow').getByText('Main menu').click()
    const inspector = page.getByRole('complementary', { name: 'Properties' })

    await expect(inspector.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(
      'Main menu',
    )
    await expect(page.getByText('Read-only access', { exact: true })).toHaveCount(1)
    await expectReadableDetails(page, inspector)
    await expect(page.getByRole('button', { name: 'Cancel' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Close', exact: true }).last().click()
    await expect(page).toHaveURL(/\/routes\/inbound$/)
  })

  test('does not open the editor to create a route with read-only routes access', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['routes'], 'viewer', ['routes'])
    mockApi.on('GET', INBOUND, noInboundRoutes())
    await page.goto('./routes/visual-plan')

    await expect(page.getByText("You can't create inbound routes")).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Create inbound route' })).toHaveCount(0)
    await expect(page.locator('.vue-flow')).toHaveCount(0)
    await page.getByRole('button', { name: 'Go to Inbound routes' }).click()
    await expect(page).toHaveURL(/\/routes\/inbound$/)
  })

  test('shows when the route does not exist', async ({ page }) => {
    await page.goto('./routes/visual-plan?route=999%2F')
    await expect(page.getByText('Inbound route not found')).toBeVisible()
  })
})
