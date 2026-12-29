//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { expect, mockPermissions, REST_V2, test, v2 } from '../fixtures/mockApi'
import { VISUAL_PLAN } from './visual-plan-data'

const PLAN = `${REST_V2}/visual-plan`
const CHANGES = `${PLAN}/changes`
const LAYOUT = `${PLAN}/layout`
const INBOUND = `${REST_V2}/inbound-routes`
const RECORDINGS = `${REST_V2}/recordings`

test.describe('visual plan, routes administrator', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockPermissions(mockApi, ['routes'], 'router')
    mockApi.on('GET', PLAN, v2({ visual_plan: VISUAL_PLAN }))
    mockApi.on('GET', INBOUND, v2({ routes: [], destinations: [] }))
    mockApi.on('PUT', LAYOUT, v2())
  })

  test('creates an inbound route', async ({ page, mockApi }) => {
    mockApi.on('POST', CHANGES, v2({ refs: { 'new-1': '0000000777/' } }))
    await page.goto('./routes/visual-plan')

    await expect(page.getByRole('heading', { name: 'Create inbound route' })).toBeVisible()
    await expect(page.getByText('Read-only access')).toHaveCount(0)
    await expect(page.getByRole('complementary', { name: 'Items' })).toBeVisible()
    const inspector = page.getByRole('complementary', { name: 'Properties' })
    await inspector.getByLabel('Name', { exact: true }).fill('Night line')
    await inspector.getByLabel('DID number').fill('0000000777')
    await inspector.getByRole('combobox', { name: 'Destination', exact: true }).click()
    await page.getByRole('option', { name: /Main menu/ }).click()

    await page.getByRole('button', { name: 'Create' }).click()
    await expect(page.getByText('Inbound route created')).toBeVisible()

    const [call] = mockApi.callsTo('POST', CHANGES)
    expect(call?.body).toMatchObject({
      changes: [
        {
          type: 'inbound_route',
          is_new: true,
          data: { extension: '0000000777', description: 'Night line' },
        },
      ],
    })
  })

  test('edits an existing route and uploads a recording', async ({ page, mockApi }) => {
    mockApi.on('POST', CHANGES, v2({ refs: { '4': '4' } }))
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
    await modal.getByRole('button', { name: 'Upload' }).click()
    await expect(inspector.getByRole('button', { name: /^Recording/ })).toContainText('holiday')

    await page.locator('.vue-flow').getByText('Main menu').click()
    await inspector.getByLabel('Name', { exact: true }).fill('Reception menu')
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Inbound route updated')).toBeVisible()
    expect(mockApi.callsTo('POST', RECORDINGS)).toHaveLength(1)
    const [call] = mockApi.callsTo('POST', CHANGES)
    expect(JSON.stringify(call?.body)).toContain('Reception menu')
  })
})
