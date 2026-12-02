//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures/mockApi'
import { AGENTS_CSRF, AGENTS_PATH, OPENAI_TRUNK, mockAgents, profile } from './agents-data'
import { AI_AGENT_TRUNK, VOIP_TRUNK, mockTrunksApi } from './trunks-data'

const trunkDrawer = (page: Page, title: string) =>
  page.getByRole('dialog').filter({ hasText: title })

const trunksGrid = (page: Page) => page.getByRole('grid', { name: 'Trunks' })

test.describe('voice agents: trunks', () => {
  test.beforeEach(({ signedIn }) => {
    void signedIn
  })

  test('lists the provider trunks with their credentials and agents', async ({ page, mockApi }) => {
    const used = profile({ agent_id: 'front_desk', name: 'Front desk', kind: 'custom' })
    used.draft.provider_binding_id = 'trunk_openai'
    mockAgents(mockApi, {
      trunks: [
        OPENAI_TRUNK,
        { ...OPENAI_TRUNK, binding_id: 'trunk_missing', name: 'No key', api_key_source: 'missing' },
      ],
      profiles: { front_desk: used },
    })
    await page.goto('./agents/trunks')

    const production = trunksGrid(page).getByRole('row', { name: /OpenAI production/ })
    await expect(production).toContainText('OpenAI')
    await expect(production).toContainText('Synchronized')
    await expect(production).toContainText('Trunk API key')
    await expect(production.getByRole('gridcell').nth(4)).toContainText('1')
    await expect(trunksGrid(page).getByRole('row', { name: /No key/ })).toContainText(
      'Missing API key',
    )
  })

  test('creates a trunk after checking its fields', async ({ page, mockApi }) => {
    const mock = mockAgents(mockApi, { trunks: [] })
    mockApi.on('POST', `${AGENTS_PATH}/trunks`, (request) => {
      expect(request.headers['x-agents-csrf']).toBe(AGENTS_CSRF)
      const trunk = {
        ...OPENAI_TRUNK,
        binding_id: 'trunk_new',
        ...(request.body as { trunk: Record<string, unknown> }).trunk,
      }
      mock.trunks.push(trunk)
      return { json: trunk }
    })
    await page.goto('./agents/trunks')

    await expect(page.getByText('No provider trunks configured')).toBeVisible()
    await page.getByRole('button', { name: 'Create trunk' }).click()
    const drawer = trunkDrawer(page, 'Create trunk')
    await expect(drawer.getByRole('combobox', { name: 'Voice provider' })).toBeDisabled()

    await drawer.getByRole('radio', { name: /Dedicated key/ }).check()
    await drawer.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(drawer.getByText('Enter a name', { exact: true })).toBeVisible()
    await expect(drawer.getByText('Enter the provider API key', { exact: true })).toBeVisible()

    await drawer.getByLabel('Name', { exact: true }).fill('OpenAI staging')
    await drawer.getByLabel('Provider API key').fill('sk-test-key')
    await drawer.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(page.getByText('Trunk created', { exact: true })).toBeVisible()
    await expect(trunksGrid(page).getByRole('row', { name: /OpenAI staging/ })).toBeVisible()
    expect(mockApi.callsTo('POST', `${AGENTS_PATH}/trunks`)[0]?.body).toEqual({
      trunk: {
        name: 'OpenAI staging',
        provider: 'openai',
        credential_mode: 'dedicated',
        api_key: 'sk-test-key',
        sip_auth_mode: 'none',
      },
      expected_revision: 0,
    })
  })

  test('tests the credential of a trunk', async ({ page, mockApi }) => {
    mockAgents(mockApi)
    await page.goto('./agents/trunks')

    await page.getByRole('button', { name: 'Edit OpenAI production' }).click()
    const drawer = trunkDrawer(page, 'Edit trunk')
    await drawer.getByRole('button', { name: 'Test credential' }).click()

    await expect(drawer.getByTestId('credential-test-result')).toContainText('Credential verified')
    expect(mockApi.callsTo('POST', `${AGENTS_PATH}/trunks/models`)[0]?.body).toMatchObject({
      provider: 'openai',
      binding_id: 'trunk_openai',
      test: true,
    })
  })

  test('updates a trunk with its revision', async ({ page, mockApi }) => {
    mockAgents(mockApi)
    mockApi.on('PUT', `${AGENTS_PATH}/trunks/:id`, (request) => ({
      json: { ...OPENAI_TRUNK, ...(request.body as { trunk: object }).trunk, revision: 2 },
    }))
    await page.goto('./agents/trunks')

    await page.getByRole('button', { name: 'Edit OpenAI production' }).click()
    const drawer = trunkDrawer(page, 'Edit trunk')
    await drawer.getByLabel('Name', { exact: true }).fill('OpenAI main')
    await drawer.getByRole('button', { name: 'Save', exact: true }).click()

    await expect(page.getByText('Trunk updated', { exact: true })).toBeVisible()
    expect(mockApi.callsTo('PUT', `${AGENTS_PATH}/trunks/trunk_openai`)[0]?.body).toMatchObject({
      trunk: { name: 'OpenAI main' },
      expected_revision: 1,
    })
  })

  test('deletes only a trunk that no agent uses', async ({ page, mockApi }) => {
    const used = profile({ agent_id: 'front_desk', name: 'Front desk', kind: 'custom' })
    used.draft.provider_binding_id = 'trunk_openai'
    const spare = { ...OPENAI_TRUNK, binding_id: 'trunk_spare', name: 'Spare' }
    const mock = mockAgents(mockApi, {
      trunks: [OPENAI_TRUNK, spare],
      profiles: { front_desk: used },
    })
    mockApi.on('DELETE', `${AGENTS_PATH}/trunks/:id`, () => {
      mock.trunks = [OPENAI_TRUNK]
      return { json: { deleted: true } }
    })
    await page.goto('./agents/trunks')

    await page.getByRole('button', { name: 'Open the menu of OpenAI production' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    const modal = page.getByRole('dialog').filter({ hasText: 'Delete trunk' })
    await expect(modal.getByTestId('trunk-in-use')).toContainText('Front desk')
    await expect(modal.getByRole('button', { name: 'Delete' })).toBeDisabled()
    await modal.getByRole('button', { name: 'Cancel' }).click()

    await page.getByRole('button', { name: 'Open the menu of Spare' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await modal.getByRole('button', { name: 'Delete' }).click()

    await expect(page.getByText('Trunk deleted', { exact: true })).toBeVisible()
    expect(mockApi.callsTo('DELETE', `${AGENTS_PATH}/trunks/trunk_spare`)[0]?.body).toEqual({
      expected_revision: 1,
    })
    await expect(trunksGrid(page).getByRole('row', { name: /Spare/ })).toHaveCount(0)
  })

  test('configures the webhook of a trunk in the SIP lab', async ({ page, mockApi }) => {
    mockAgents(mockApi, { sipLab: true })
    mockApi.on('POST', `${AGENTS_PATH}/trunks/:id/configure-webhook`, { json: { ok: true } })
    await page.goto('./agents/trunks')

    const row = trunksGrid(page).getByRole('row', { name: /OpenAI production/ })
    await expect(row).toContainText('Not configured')
    await row.getByRole('button', { name: 'Configure webhook' }).click()

    await expect(page.getByText('Webhook configured', { exact: true })).toBeVisible()
    expect(
      mockApi.callsTo('POST', `${AGENTS_PATH}/trunks/trunk_openai/configure-webhook`)[0]?.body,
    ).toEqual({ expected_revision: 1 })
  })

  test('shows why the webhook cannot be configured', async ({ page, mockApi }) => {
    mockAgents(mockApi, { sipLab: true })
    mockApi.on('POST', `${AGENTS_PATH}/trunks/:id/configure-webhook`, {
      status: 503,
      json: { error: 'request_unavailable' },
    })
    await page.goto('./agents/trunks')

    await trunksGrid(page)
      .getByRole('row', { name: /OpenAI production/ })
      .getByRole('button', { name: 'Configure webhook' })
      .click()

    await expect(page.getByText('Cannot configure webhook', { exact: true })).toBeVisible()
  })
})

test.describe('trunks page: voice agent trunks', () => {
  test.beforeEach(({ signedIn }) => {
    void signedIn
  })

  test('opens the trunks of the voice agents', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi, { trunks: [VOIP_TRUNK, AI_AGENT_TRUNK], gateways: [] })
    mockAgents(mockApi)
    mockApi.allowUnmockedCalls()
    await page.goto('./trunks/voip')

    const row = page.getByRole('row', { name: /VoiceAgentTrunk_2/ })
    await expect(row).toContainText('AI agents')
    await row.getByRole('button', { name: /Go to Voice agents/ }).click()

    await expect(page).toHaveURL(/\/agents\/trunks$/)
    await expect(trunksGrid(page).getByRole('row', { name: /OpenAI production/ })).toBeVisible()
  })

  test('keeps the trunk read only when the voice agents are disabled', async ({
    page,
    mockApi,
  }) => {
    mockTrunksApi(mockApi, { trunks: [VOIP_TRUNK, AI_AGENT_TRUNK], gateways: [] })
    mockApi.allowUnmockedCalls()
    await page.goto('./trunks/voip')

    const row = page.getByRole('row', { name: /VoiceAgentTrunk_2/ })
    await expect(row).toContainText('Read-only')
    await expect(row.getByRole('button', { name: /Go to Voice agents/ })).toHaveCount(0)
  })
})
