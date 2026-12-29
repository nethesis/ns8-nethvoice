//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import { expect, mockPermissions, test, type MockApi } from '../fixtures/mockApi'
import { expectReadableDetails } from '../fixtures/readOnlyDetails'
import { AGENTS_PATH, OPENAI_TRUNK, emptyDraft, mockAgents, profile } from './agents-data'
import { AI_AGENT_TRUNK, VOIP_TRUNK, mockTrunksApi } from './trunks-data'

const sideMenu = (page: Page) => page.getByRole('navigation').first()

const agentsGrid = (page: Page) => page.getByRole('grid', { name: 'Agents' })

const trunksGrid = (page: Page) => page.getByRole('grid', { name: 'Provider connections' })

const mutations = (mockApi: MockApi) =>
  mockApi.calls.filter(
    (call) =>
      call.path.startsWith(AGENTS_PATH) &&
      call.method !== 'GET' &&
      call.path !== `${AGENTS_PATH}/runs/search`,
  )

function frontDesk() {
  const draft = emptyDraft()

  draft.provider_binding_id = 'trunk_openai'
  draft.conversation = {
    ...draft.conversation,
    model: 'gpt-live-1',
    voice: 'coral',
    greeting: 'Welcome to the office',
    instructions: 'Greet the caller and transfer them.',
    options: {
      backend_model: 'gpt-6-luna',
      backend_instructions: 'Use the tools.',
      reasoning_effort: 'medium',
      verbosity: 'low',
      service_tier: 'default',
      max_output_tokens: 2048,
    },
  }
  for (const binding of draft.tool_bindings) {
    if (binding.tool_id === 'pbx.transfer') {
      binding.config = {
        ...(binding.config as object),
        queues_enabled: true,
        queue_allowlist: ['queue:401'],
      }
    }
  }
  return profile({
    agent_id: 'front_desk',
    name: 'Front desk',
    kind: 'custom',
    workflow_version: 1,
    draft_version: 1,
    enabled: true,
    routable: true,
    draft,
  })
}

test.describe('voice agents for an administrator of the section', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockPermissions(mockApi, ['agents'], 'agents.admin')
  })

  test('opens the voice agents from the menu and the home page', async ({ page, mockApi }) => {
    mockAgents(mockApi, { profiles: { front_desk: frontDesk() } })
    await page.goto('./')

    await expect(page).toHaveURL(/\/agents$/)
    await expect(sideMenu(page).getByRole('link')).toHaveText(['Voice agents'])
    await expect(page.getByRole('heading', { name: 'Voice agents', level: 1 })).toBeVisible()
    await expect(page.getByTestId('read-only-notice')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Create agent' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Go to Inbound routes' })).toHaveCount(0)
    await expect(agentsGrid(page).getByRole('button', { name: 'Edit Front desk' })).toBeVisible()

    await page
      .getByRole('navigation', { name: 'Tabs' })
      .getByRole('button', { name: 'Provider connections' })
      .click()
    await expect(page.getByRole('button', { name: 'Create provider connection' })).toBeVisible()
    await expect(
      trunksGrid(page).getByRole('button', { name: 'Edit OpenAI production' }),
    ).toBeVisible()
  })

  test('changes an agent', async ({ page, mockApi }) => {
    const mock = mockAgents(mockApi, { profiles: { front_desk: frontDesk() } })
    await page.goto('./agents/agents/front_desk')

    await page.getByLabel(/^Greeting/).fill('Good morning')
    await page.getByRole('button', { name: 'Save draft' }).click()

    await expect(page.getByText('Draft saved', { exact: true })).toBeVisible()
    expect(mock.profiles.front_desk?.revision).toBe(2)
  })

  test('shows the no access page, not a loop, when the preview is disabled', async ({
    page,
    mockApi,
  }) => {
    mockApi.allowUnmockedCalls()
    await page.goto('./')

    await expect(page).toHaveURL(/\/no-access$/)
    await expect(page.getByRole('link', { name: 'Voice agents' })).toHaveCount(0)

    await page.goto('./agents/trunks')
    await expect(page).toHaveURL(/\/no-access$/)
    await expect(page.getByText('Voice agents not available')).toBeVisible()
  })

  test('goes to the voice agents from a trunk of the agents', async ({ page, mockApi }) => {
    mockPermissions(mockApi, ['trunks', 'agents'], 'agents.admin')
    mockTrunksApi(mockApi, { trunks: [VOIP_TRUNK, AI_AGENT_TRUNK], gateways: [] })
    mockAgents(mockApi)
    mockApi.allowUnmockedCalls()
    await page.goto('./trunks/voip')

    const row = page.getByRole('row', { name: /VoiceAgentTrunk_2/ })
    await row.getByRole('button', { name: /Go to Voice agents/ }).click()
    await expect(page).toHaveURL(/\/agents\/trunks$/)
  })
})

test.describe('voice agents for a read-only administrator', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockPermissions(mockApi, ['agents'], 'agents.viewer', ['agents'])
  })

  test('lists the agents without the controls that change them', async ({ page, mockApi }) => {
    mockAgents(mockApi, { profiles: { receptionist: profile(), front_desk: frontDesk() } })
    await page.goto('./agents/agents?create=basic_voice')

    await expect(page.getByTestId('read-only-notice')).toContainText('Read-only access')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Create agent' })).toHaveCount(0)
    await expect(page.getByTestId('setup-notice')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Edit / })).toHaveCount(0)
    await expect(agentsGrid(page).getByRole('button', { name: 'Details Front desk' })).toBeVisible()

    await page.getByRole('button', { name: 'Open the menu of Front desk' }).click()
    await expect(page.getByRole('menuitem')).toHaveText(['Go to Activity'])
    await page.keyboard.press('Escape')

    await agentsGrid(page).getByRole('button', { name: 'Details Front desk' }).click()
    await expect(page).toHaveURL(/\/agents\/agents\/front_desk$/)
    expect(mutations(mockApi)).toEqual([])
  })

  test('shows an agent with every value readable', async ({ page, mockApi }) => {
    mockAgents(mockApi, { profiles: { front_desk: frontDesk() } })
    await page.goto('./agents/agents/front_desk')

    await expect(page.getByTestId('read-only-notice')).toBeVisible()
    const form = page.locator('form')
    await expect(form.getByRole('textbox', { name: 'Name' })).toHaveValue('Front desk')
    await expect(form.getByRole('textbox', { name: 'Provider connection' })).toHaveValue(
      'OpenAI production',
    )
    await expect(form.getByRole('textbox', { name: 'Voice model' })).toHaveValue('gpt-live-1.1')
    await expect(form.getByRole('textbox', { name: 'Reasoning effort' })).toBeVisible()
    await expect(form.getByRole('textbox', { name: 'Greeting' })).toHaveValue(
      'Welcome to the office',
    )
    await expect(form.getByRole('textbox', { name: 'Queues' })).toHaveValue('Sales (401)')
    await expect(form.getByRole('textbox', { name: 'Transfer calls' })).toHaveValue('Enabled')
    await page.getByRole('button', { name: 'Troubleshooting' }).click()
    await expect(form.getByRole('textbox', { name: 'Call transcription' })).toBeVisible()
    await expectReadableDetails(page, form)

    for (const name of ['Save draft', 'Publish', 'Refresh models', 'Manage destinations']) {
      await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0)
    }
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(page).toHaveURL(/\/agents\/agents$/)
    expect(mockApi.callsTo('POST', `${AGENTS_PATH}/trunks/models`)).toEqual([])
    expect(mutations(mockApi)).toEqual([])
  })

  test('lists the trunks and opens their details', async ({ page, mockApi }) => {
    mockAgents(mockApi, {
      sipLab: true,
      trunks: [{ ...OPENAI_TRUNK, sync_status: 'error' }],
    })
    await page.goto('./agents/trunks')

    const row = trunksGrid(page).getByRole('row', { name: /OpenAI production/ })
    await expect(row).toContainText('Not configured')
    for (const name of [
      'Create provider connection',
      'Retry synchronization',
      'Configure webhook',
    ]) {
      await expect(page.getByRole('button', { name })).toHaveCount(0)
    }
    await expect(
      page.getByRole('button', { name: 'Open the menu of OpenAI production' }),
    ).toHaveCount(0)
    await row.getByRole('button', { name: 'Details OpenAI production' }).click()

    const drawer = page.getByRole('dialog', { name: 'Details of OpenAI production' })
    await expect(drawer.getByRole('textbox', { name: 'Voice provider' })).toHaveValue('OpenAI')
    await expect(drawer.getByRole('textbox', { name: 'API key source' })).toHaveValue(
      'Dedicated key',
    )
    await expectReadableDetails(page, drawer)
    for (const name of ['Save', 'Test credential']) {
      await expect(drawer.getByRole('button', { name, exact: true })).toHaveCount(0)
    }
    await drawer.getByRole('button', { name: 'Close', exact: true }).last().click()
    await expect(drawer).toBeHidden()
    expect(mutations(mockApi)).toEqual([])
  })

  test('searches the activity', async ({ page, mockApi }) => {
    mockAgents(mockApi)
    await page.goto('./agents/activity')

    await page.getByPlaceholder('Filter by number, agent or ID').fill('333')
    await expect
      .poll(() => mockApi.callsTo('POST', `${AGENTS_PATH}/runs/search`).length)
      .toBeGreaterThan(0)
    expect(mutations(mockApi)).toEqual([])
  })
})

test.describe('voice agents for an administrator without the section', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockPermissions(mockApi, ['trunks'], 'trunks.admin')
  })

  test('hides the voice agents and their trunks button', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi, { trunks: [VOIP_TRUNK, AI_AGENT_TRUNK], gateways: [] })
    mockAgents(mockApi)
    mockApi.allowUnmockedCalls()
    await page.goto('./trunks/voip')

    await expect(sideMenu(page).getByRole('link')).toHaveText(['Trunks'])
    const row = page.getByRole('row', { name: /VoiceAgentTrunk_2/ })
    await expect(row).toContainText('Read-only')
    await expect(row.getByRole('button', { name: /Go to Voice agents/ })).toHaveCount(0)

    await page.goto('./agents/agents/front_desk')
    await expect(page).toHaveURL(/\/agents\/agents\/front_desk$/)
    await expect(page.getByText('Restricted page')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Go to Trunks' })).toBeVisible()
    expect(mockApi.callsTo('GET', `${AGENTS_PATH}/access`)).toEqual([])
  })
})
