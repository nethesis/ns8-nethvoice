//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import { expect, mockPermissions, test, v2, v2Error } from '../fixtures/mockApi'
import {
  AGENTS_CSRF,
  AGENTS_PATH,
  agentsError,
  consultationDraft,
  emptyDraft,
  mockAgents,
  profile,
  type ProfileMock,
} from './agents-data'

const drawer = (page: Page) => page.getByRole('dialog').filter({ hasText: 'Create agent' })

const drawerButton = (page: Page, name: string) =>
  drawer(page).getByRole('button', { name, exact: true })

const tabs = (page: Page) => page.getByRole('navigation', { name: 'Tabs' }).getByRole('button')

const sideMenu = (page: Page) => page.getByRole('navigation').first()

const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

async function choose(page: Page, label: string, option: string | RegExp) {
  const field = page.getByRole('combobox', { name: label, exact: true })
  await field.click()
  await field.fill('')
  await page.getByRole('option', { name: option, exact: typeof option === 'string' }).click()
}

function ready(values: Record<string, unknown> = {}): ProfileMock {
  const draft = emptyDraft()

  draft.provider_binding_id = 'trunk_openai'
  draft.conversation = {
    ...draft.conversation,
    model: 'gpt-live-1.1',
    voice: 'coral',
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
    ...values,
  })
}

test.describe('voice agents: menu and access', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockApi.allowUnmockedCalls()
  })

  test('hides the section when the preview is disabled', async ({ page, mockApi }) => {
    await page.goto('./dashboard')

    await expect(sideMenu(page).getByRole('link', { name: 'Integrations' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Voice agents' })).toHaveCount(0)
    expect(mockApi.callsTo('GET', `${AGENTS_PATH}/access`).length).toBeGreaterThan(0)

    await page.goto('./agents/trunks')

    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(page.getByText('Voice agents not available')).toBeVisible()
  })

  test('shows the section above Integrations when the preview is enabled', async ({
    page,
    mockApi,
  }) => {
    mockAgents(mockApi)
    await page.goto('./dashboard')

    const links = sideMenu(page).getByRole('link')
    await expect(links).toHaveText([
      'Dashboard',
      'Users and groups',
      'Trunks',
      'Dialplan',
      'Physical phones',
      'Voice agents',
      'Integrations',
      'Access control',
    ])
    await links.filter({ hasText: 'Voice agents' }).click()

    await expect(page).toHaveURL(/\/agents$/)
    await expect(page.getByRole('heading', { name: 'Voice agents', level: 1 })).toBeVisible()
    await expect(tabs(page)).toHaveText(['Agents', 'Provider connections', 'Activity'])
    await expect(page.getByRole('link', { name: 'Voice agents' })).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  test('hides the section from limited administrators without asking the server', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['dashboard', 'users', 'trunks', 'routes', 'phones', 'integrations'])
    mockAgents(mockApi)
    await page.goto('./dashboard')

    await expect(sideMenu(page).getByRole('link', { name: 'Integrations' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Voice agents' })).toHaveCount(0)

    await page.goto('./agents')

    await expect(page).toHaveURL(/\/agents$/)
    await expect(page.getByRole('heading', { name: 'Voice agents', level: 1 })).toBeVisible()
    await expect(page.getByText('Restricted page')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Go to Dashboard' })).toBeVisible()
    expect(mockApi.callsTo('GET', `${AGENTS_PATH}/access`)).toEqual([])
  })

  test('keeps the shell working when the access check fails', async ({ page, mockApi }) => {
    mockApi.on('GET', `${AGENTS_PATH}/access`, agentsError(503, 'access_unavailable'))
    await page.goto('./dashboard')

    await expect(sideMenu(page).getByRole('link', { name: 'Integrations' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Voice agents' })).toHaveCount(0)
  })
})

test.describe('voice agents: list', () => {
  test.beforeEach(({ signedIn }) => {
    void signedIn
  })

  test('lists, filters and opens the agents', async ({ page, mockApi }) => {
    mockAgents(mockApi, {
      profiles: { receptionist: profile(), front_desk: ready({ draft_version: 2 }) },
    })
    await page.goto('./agents/agents')

    const table = page.getByRole('grid', { name: 'Agents' })
    await expect(table.getByRole('row')).toHaveCount(3)
    const frontDesk = table.getByRole('row', { name: /Front desk/ })
    await expect(frontDesk).toContainText('OpenAI production')
    await expect(frontDesk).toContainText('Modified')
    await expect(table.getByRole('row', { name: /Receptionist/ })).toContainText('Built-in')
    await expect(table.getByRole('row', { name: /Receptionist/ })).toContainText('Not selected')

    await page.getByRole('textbox', { name: 'Filter agents' }).fill('front')
    await expect(table.getByRole('row')).toHaveCount(2)
    await page.getByRole('textbox', { name: 'Filter agents' }).fill('nothing like this')
    await expect(page.getByText('No agents found')).toBeVisible()
    await page.getByRole('button', { name: 'Reset filters' }).last().click()
    await expect(table.getByRole('row')).toHaveCount(3)

    await page.getByRole('button', { name: 'Open the menu of Front desk' }).click()
    await page.getByRole('menuitem', { name: 'Go to Activity' }).click()
    await expect(page).toHaveURL(/\/agents\/activity\?agent_id=front_desk$/)

    await page.goto('./agents/agents')
    await page.getByRole('button', { name: 'Edit Front desk' }).click()
    await expect(page).toHaveURL(/\/agents\/agents\/front_desk$/)
    await expect(page.getByRole('heading', { name: 'Front desk', level: 1 })).toBeVisible()
  })

  test('guides the setup and links to the inbound routes', async ({ page, mockApi }) => {
    mockAgents(mockApi, {
      trunks: [],
      profiles: { receptionist: profile({ in_use: false }) },
    })
    mockApi.allowUnmockedCalls()
    await page.goto('./agents/agents')

    const notice = page.getByTestId('setup-notice')
    await expect(notice).toContainText('Agents can’t answer calls yet')
    await expect(notice.locator('[data-step]')).toHaveCount(3)
    await notice.getByRole('link', { name: 'Provider connections' }).click()
    await expect(page).toHaveURL(/\/agents\/trunks$/)

    await page.goto('./agents/agents')
    await page.getByRole('button', { name: 'Go to Inbound routes' }).click()
    await expect(page).toHaveURL(/\/routes\/inbound$/)
  })

  test('shows the empty state and a load error', async ({ page, mockApi }) => {
    const mock = mockAgents(mockApi, { profiles: {} })
    await page.goto('./agents/agents')

    await expect(page.getByText('No agents configured')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create agent' })).toHaveCount(1)

    mock.profiles = { receptionist: profile() }
    mockApi.on('GET', `${AGENTS_PATH}/profiles`, agentsError(503, 'request_unavailable'))
    await page.reload()
    await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
  })

  test('deletes a custom agent', async ({ page, mockApi }) => {
    const mock = mockAgents(mockApi, {
      profiles: { receptionist: profile(), front_desk: ready() },
    })
    await page.goto('./agents/agents')

    await page.getByRole('button', { name: 'Open the menu of Receptionist' }).click()
    await expect(page.getByRole('menuitem', { name: 'Delete' })).toHaveCount(0)
    await expect(page.getByRole('menu')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)

    await page.getByRole('button', { name: 'Open the menu of Front desk' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    const modal = page.getByRole('dialog').filter({ hasText: 'Delete agent' })
    await expect(modal).toContainText('Agent "Front desk" will be deleted.')
    await modal.getByRole('button', { name: 'Delete' }).click()

    await expect(page.getByText('Agent deleted', { exact: true })).toBeVisible()
    expect(mockApi.callsTo('DELETE', `${AGENTS_PATH}/profiles/front_desk`)).toHaveLength(1)
    expect(mock.deletedRevisions).toEqual(['1'])
    expect(mock.csrfHeaders).toEqual([AGENTS_CSRF])
    await expect(page.getByRole('grid', { name: 'Agents' }).getByRole('row')).toHaveCount(2)
  })
})

test.describe('voice agents: create', () => {
  test.beforeEach(({ signedIn }) => {
    void signedIn
  })

  test('checks each step and publishes a new agent', async ({ page, mockApi }) => {
    const mock = mockAgents(mockApi)
    await page.goto('./agents/agents')

    await page.getByRole('button', { name: 'Create agent' }).click()
    await expect(page).toHaveURL(/\/agents\/agents\?create=basic_voice$/)
    await expect(drawer(page).getByText('Step 1/3')).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Provider connection' })).toHaveValue(
      /OpenAI production/,
    )
    await expect(page.getByRole('combobox', { name: 'Default language' })).toHaveValue(
      'Italiano (it)',
    )

    await drawerButton(page, 'Next').click()
    await expect(drawer(page).getByText('Enter a name', { exact: true })).toBeVisible()
    await page.getByLabel('Name', { exact: true }).fill('Front desk')
    await drawerButton(page, 'Next').click()

    await expect(drawer(page).getByText('Step 2/3')).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Voice model' })).toHaveValue(/GPT Live 1\.1/)
    await drawerButton(page, 'Next').click()
    await expect(drawer(page).getByText('Step 2/3')).toBeVisible()
    await expect(drawer(page).getByText('Select a voice', { exact: true })).toBeVisible()
    await choose(page, 'Voice', 'Coral')
    await page.getByLabel('Conversation instructions').fill('Greet and transfer.')
    await drawerButton(page, 'Next').click()

    await expect(drawer(page).getByText('Step 3/3')).toBeVisible()
    await drawerButton(page, 'Publish').click()

    await expect(page).toHaveURL(/\/agents\/agents$/)
    await expect(page.getByText('Agent published', { exact: true })).toBeVisible()
    expect(mockApi.callsTo('POST', `${AGENTS_PATH}/profiles`)).toHaveLength(1)
    expect(mockApi.callsTo('POST', `${AGENTS_PATH}/profiles/agent_new/publish`)).toHaveLength(1)
    expect(mock.csrfHeaders.every((header) => header === AGENTS_CSRF)).toBe(true)
    expect(mock.profiles.agent_new?.draft.conversation).toMatchObject({
      model: 'gpt-live-1.1',
      voice: 'coral',
      language: 'it',
    })
  })

  test('asks before closing with changes and saves a draft', async ({ page, mockApi }) => {
    const warnings: string[] = []
    page.on('console', (message) => {
      if (message.type() === 'warning') warnings.push(message.text())
    })
    const mock = mockAgents(mockApi)
    await page.goto('./agents/agents')
    await page.getByRole('button', { name: 'Create agent' }).click()

    await page.getByLabel('Name', { exact: true }).fill('Night service')
    await page.getByRole('button', { name: 'Close side drawer' }).click()

    const dialog = page.getByRole('dialog').filter({ hasText: 'Unsaved changes' })
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Night service')

    await page.goBack()
    await expect(dialog.getByRole('heading', { name: 'Unsaved changes' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Save draft' }).click()

    await expect(page.getByText('Agent saved as draft', { exact: true })).toBeVisible()
    await expect(page).toHaveURL(/\/agents\/agents$/)
    await expect(drawer(page)).toHaveCount(0)
    expect(mock.profiles.agent_new?.name).toBe('Night service')
    expect(mockApi.callsTo('POST', `${AGENTS_PATH}/profiles`)[0]?.body).toMatchObject({
      expected_revision: 0,
    })
    expect(warnings.filter((text) => text.includes('FocusTrap'))).toEqual([])
  })

  test('saves a draft without a trunk from the first step', async ({ page, mockApi }) => {
    const mock = mockAgents(mockApi, { trunks: [] })
    await page.goto('./agents/agents?create=basic_voice')

    await page.getByLabel('Name', { exact: true }).fill('Draft desk')
    await drawerButton(page, 'Next').click()
    await expect(drawer(page).getByText('Step 1/3')).toBeVisible()
    await expect(
      drawer(page).getByText('Select a provider connection', { exact: true }),
    ).toBeVisible()

    await drawerButton(page, 'Save draft').click()

    await expect(page.getByText('Agent saved as draft', { exact: true })).toBeVisible()
    await expect(page).toHaveURL(/\/agents\/agents$/)
    await expect(drawer(page)).toHaveCount(0)
    expect(mock.profiles.agent_new?.name).toBe('Draft desk')
    expect(mock.profiles.agent_new?.draft.provider_binding_id).toBeNull()
    expect(mockApi.callsTo('POST', `${AGENTS_PATH}/profiles/agent_new/publish`)).toEqual([])
  })

  test('discards the new agent', async ({ page, mockApi }) => {
    mockAgents(mockApi)
    await page.goto('./agents/agents?create=basic_voice')

    await page.getByLabel('Name', { exact: true }).fill('Night service')
    await drawerButton(page, 'Cancel').click()
    await page
      .getByRole('dialog')
      .filter({ hasText: 'Unsaved changes' })
      .getByRole('button', { name: 'Don’t save' })
      .click()

    await expect(page).toHaveURL(/\/agents\/agents$/)
    await expect(drawer(page)).toHaveCount(0)
    expect(mockApi.callsTo('POST', `${AGENTS_PATH}/profiles`)).toEqual([])
  })
})

test.describe('voice agents: agent page', () => {
  test.beforeEach(({ signedIn }) => {
    void signedIn
  })

  test('saves a draft and publishes it', async ({ page, mockApi }) => {
    const mock = mockAgents(mockApi, { profiles: { front_desk: ready() } })
    await page.goto('./agents/agents/front_desk')

    const footer = page.getByTestId('agent-footer')
    await expect(footer).toHaveText('Published version 1')
    await expect(page.getByRole('button', { name: 'Save draft' })).toBeDisabled()

    await page.getByLabel(/^Greeting/).fill('Welcome to the office')
    await expect(footer).toHaveText('Unsaved changes')
    await page.getByRole('button', { name: 'Save draft' }).click()

    await expect(page.getByText('Draft saved', { exact: true })).toBeVisible()
    expect(mock.profiles.front_desk?.revision).toBe(2)
    await expect(page.getByText('Draft not published')).toBeVisible()

    await page.getByRole('button', { name: 'Publish', exact: true }).click()
    await expect(page.getByText('Agent published', { exact: true })).toBeVisible()
    await expect(page).toHaveURL(/\/agents\/agents$/)
    expect(mock.profiles.front_desk?.workflow_version).toBe(2)
  })

  test('opens an agent saved with a retired model as its current model and publishes it', async ({
    page,
    mockApi,
  }) => {
    const agent = ready({ draft_version: 2 })
    agent.draft.conversation.model = 'gpt-live-1'
    const mock = mockAgents(mockApi, { profiles: { front_desk: agent } })
    await page.goto('./agents/agents/front_desk')

    await expect(page.getByRole('combobox', { name: 'Voice model' })).toHaveValue(/GPT Live 1\.1/)
    await expect(page.getByRole('combobox', { name: 'Voice', exact: true })).toHaveValue('Coral')
    await expect(page.getByTestId('publish-blocked')).toHaveCount(0)
    await expect(page.getByText('The saved model is unavailable', { exact: false })).toHaveCount(0)

    await page.getByRole('button', { name: 'Publish', exact: true }).click()
    await expect(page.getByText('Agent published', { exact: true })).toBeVisible()
    expect(mock.profiles.front_desk?.workflow_version).toBe(2)
  })

  test('asks before saving over a change made elsewhere', async ({ page, mockApi }) => {
    const mock = mockAgents(mockApi, { profiles: { front_desk: ready() } })
    await page.goto('./agents/agents/front_desk')

    await page.getByLabel(/^Greeting/).fill('Welcome to the office')
    const opened = mock.profiles.front_desk as ProfileMock
    mock.profiles.front_desk = {
      ...opened,
      revision: 2,
      draft: {
        ...opened.draft,
        conversation: { ...opened.draft.conversation, greeting: 'Good morning' },
      },
    }
    await page.getByRole('button', { name: 'Save draft' }).click()

    const dialog = page.getByRole('dialog').filter({ hasText: 'Agent changed elsewhere' })
    await expect(dialog).toContainText('Agent Front desk was saved somewhere else')
    await dialog.getByRole('button', { name: 'Save my changes' }).click()

    await expect
      .poll(() => mock.profiles.front_desk?.draft.conversation.greeting)
      .toBe('Welcome to the office')
    expect(mock.profiles.front_desk?.revision).toBe(3)
  })

  test('merges a change made elsewhere to another field', async ({ page, mockApi }) => {
    const mock = mockAgents(mockApi, { profiles: { front_desk: ready() } })
    await page.goto('./agents/agents/front_desk')

    await page.getByLabel(/^Greeting/).fill('Welcome to the office')
    const opened = mock.profiles.front_desk as ProfileMock
    mock.profiles.front_desk = { ...opened, revision: 2, name: 'Reception' }
    await page.getByRole('button', { name: 'Save draft' }).click()

    await expect(page.getByText('Draft saved', { exact: true })).toBeVisible()
    await expect(
      page.getByRole('dialog').filter({ hasText: 'Agent changed elsewhere' }),
    ).toHaveCount(0)
    expect(mock.profiles.front_desk?.name).toBe('Reception')
    expect(mock.profiles.front_desk?.draft.conversation.greeting).toBe('Welcome to the office')
  })

  test('discards my changes to load the version saved elsewhere', async ({ page, mockApi }) => {
    const mock = mockAgents(mockApi, { profiles: { front_desk: ready() } })
    await page.goto('./agents/agents/front_desk')

    await page.getByLabel(/^Greeting/).fill('Lost edit')
    const opened = mock.profiles.front_desk as ProfileMock
    mock.profiles.front_desk = {
      ...opened,
      revision: 2,
      draft: {
        ...opened.draft,
        conversation: { ...opened.draft.conversation, greeting: 'Saved elsewhere' },
      },
    }
    await page.getByRole('button', { name: 'Save draft' }).click()
    const dialog = page.getByRole('dialog').filter({ hasText: 'Agent changed elsewhere' })
    await dialog.getByRole('button', { name: 'Discard my changes' }).click()

    await expect(page.getByText('Saved settings loaded', { exact: true })).toBeVisible()
    await expect(page.getByLabel(/^Greeting/)).toHaveValue('Saved elsewhere')
    await expect(page.getByTestId('agent-footer')).not.toHaveText('Unsaved changes')
  })

  test('shows a server validation error on its field', async ({ page, mockApi }) => {
    mockAgents(
      mockApi,
      { profiles: { front_desk: ready() } },
      {
        'PUT /profiles/:id': () =>
          agentsError(422, 'invalid_configuration', 'draft.max_call_duration_seconds'),
      },
    )
    await page.goto('./agents/agents/front_desk')

    await page.getByLabel(/^Greeting/).fill('Changed')
    await page.getByRole('button', { name: 'Save draft' }).click()

    await expect(page.getByLabel('Maximum call duration')).toBeFocused()
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test('asks before leaving with unsaved changes', async ({ page, mockApi }) => {
    mockApi.allowUnmockedCalls()
    mockAgents(mockApi, { profiles: { front_desk: ready() } })
    await page.goto('./agents/agents/front_desk')

    await page.getByLabel('Name', { exact: true }).fill('Reception')
    await page.getByRole('link', { name: 'Agents', exact: true }).click()

    const dialog = page.getByRole('dialog').filter({ hasText: 'Unsaved changes' })
    await expect(dialog).toContainText('Save the changes as a draft')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(page).toHaveURL(/\/agents\/agents\/front_desk$/)
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Reception')

    await sideMenu(page).getByRole('link', { name: 'Trunks' }).click()
    await dialog.getByRole('button', { name: 'Don’t save' }).click()
    await expect(page).toHaveURL(/\/trunks/)
  })

  test('restores the unsaved changes after signing in again', async ({ page, mockApi }) => {
    let expired = true
    mockAgents(
      mockApi,
      { profiles: { front_desk: ready() } },
      {
        'PUT /profiles/:id': () => {
          if (!expired) {
            return undefined
          }
          expired = false
          return v2Error(401, 'session_expired', [], 'Unauthorized: session expired')
        },
      },
    )
    await page.goto('./agents/agents/front_desk')

    await page.getByLabel('Name', { exact: true }).fill('Reception')
    await page.getByRole('button', { name: 'Save draft' }).click()

    await expect(page).toHaveURL(/\/login\?redirect=/)
    await page.getByRole('textbox', { name: 'Username' }).fill('admin')
    await page.getByRole('textbox', { name: 'Password' }).fill('correct-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page).toHaveURL(/\/agents\/agents\/front_desk$/)
    await expect(page.getByText('Unsaved changes restored', { exact: true })).toBeVisible()
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Reception')
    await expect(page.getByTestId('agent-footer')).toHaveText('Unsaved changes')
  })

  test('blocks publishing when the provider rejects the trunk key', async ({ page, mockApi }) => {
    mockAgents(
      mockApi,
      { profiles: { front_desk: ready({ draft_version: 2 }) } },
      {
        'POST /trunks/models': () => agentsError(422, 'provider_credentials_rejected'),
      },
    )
    await page.goto('./agents/agents/front_desk')

    await expect(page.getByText('Model discovery failed', { exact: false })).toBeVisible()
    await expect(page.getByTestId('publish-blocked')).toHaveText(
      'The provider rejected the API key of the provider connection. Fix the provider connection before publishing.',
    )
    await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeDisabled()
    expect(mockApi.callsTo('POST', `${AGENTS_PATH}/profiles/front_desk/publish`)).toEqual([])

    await page.getByRole('link', { name: 'Agents', exact: true }).click()
    await tabs(page).filter({ hasText: 'Provider connections' }).click()
    const row = page.getByRole('grid', { name: 'Provider connections' }).getByRole('row', {
      name: /OpenAI production/,
    })
    await expect(row.getByTestId('credential-rejected')).toContainText('API key rejected')
  })

  test('blocks publishing a voice the model does not offer', async ({ page, mockApi }) => {
    const agent = ready({ draft_version: 2 })
    agent.draft.conversation.voice = 'retired'
    mockAgents(mockApi, { profiles: { front_desk: agent } })
    await page.goto('./agents/agents/front_desk')

    await expect(page.getByTestId('publish-blocked')).toHaveText(
      'The selected voice is not available. Choose another one before publishing.',
    )
    await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeDisabled()

    await choose(page, 'Voice', 'Coral')
    await expect(page.getByTestId('publish-blocked')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeEnabled()
  })

  test('asks before publishing when the provider cannot be reached', async ({ page, mockApi }) => {
    const mock = mockAgents(
      mockApi,
      { profiles: { front_desk: ready({ draft_version: 2 }) } },
      {
        'POST /trunks/models': () => agentsError(503, 'request_unavailable'),
      },
    )
    await page.goto('./agents/agents/front_desk')

    await expect(page.getByTestId('publish-blocked')).toHaveCount(0)
    await page.getByRole('button', { name: 'Publish', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Publish without checking the provider?' })
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    expect(mockApi.callsTo('POST', `${AGENTS_PATH}/profiles/front_desk/publish`)).toEqual([])

    await page.getByRole('button', { name: 'Publish', exact: true }).click()
    await dialog.getByRole('button', { name: 'Publish anyway' }).click()
    await expect(page.getByText('Agent published', { exact: true })).toBeVisible()
    expect(mock.profiles.front_desk?.workflow_version).toBe(2)
  })

  test('explains the conversation of the consultation assistant', async ({ page, mockApi }) => {
    mockAgents(mockApi, {
      profiles: {
        consultation_assistant: profile({
          agent_id: 'consultation_assistant',
          agent_type: 'consultation',
          name: 'Consultation assistant',
          draft: consultationDraft(),
        }),
      },
    })
    await page.goto('./agents/agents/consultation_assistant')

    await expect(
      page.getByText('What the assistant says when the colleague answers.', { exact: false }),
    ).toBeVisible()
    await expect(
      page.getByText('How the assistant talks to the colleague', { exact: false }),
    ).toBeVisible()
    await expect(page.getByText('when to transfer', { exact: false })).toHaveCount(0)
    await expect(page.getByText('greet the caller', { exact: false })).toHaveCount(0)
  })

  test('creates a trunk from the agent page', async ({ page, mockApi }) => {
    const mock = mockAgents(mockApi, { trunks: [], profiles: { receptionist: profile() } })
    mockApi.on('POST', `${AGENTS_PATH}/trunks`, (request) => {
      const trunk = {
        binding_id: 'trunk_new',
        revision: 1,
        sync_status: 'synced',
        api_key_configured: false,
        api_key_source: 'environment',
        webhook_secret_configured: false,
        ...(request.body as { trunk: Record<string, unknown> }).trunk,
      }
      mock.trunks.push(trunk)
      return v2({ id: trunk.binding_id, trunk }, 201)
    })
    await page.goto('./agents/agents/receptionist')

    await page.getByRole('button', { name: 'Create provider connection' }).click()
    const trunkDrawer = page.getByRole('dialog').filter({ hasText: 'Create provider connection' })
    await trunkDrawer.getByLabel('Name', { exact: true }).fill('OpenAI staging')
    await trunkDrawer.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(page.getByText('Provider connection created', { exact: true })).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Provider connection' })).toHaveValue(
      /OpenAI staging/,
    )
  })
})

test.describe('voice agents: layout', () => {
  test.beforeEach(({ signedIn }) => {
    void signedIn
  })

  test('fits a phone screen', async ({ page, mockApi }) => {
    mockAgents(mockApi, { profiles: { receptionist: profile(), front_desk: ready() } })
    await page.setViewportSize({ width: 390, height: 844 })

    for (const path of ['./agents/agents', './agents/trunks', './agents/agents/front_desk']) {
      await page.goto(path)
      await expect(page.getByText(/Front desk|OpenAI production/).first()).toBeVisible()
      expect(await noHorizontalScroll(page)).toBe(true)
    }
    await page.goto('./agents/agents?create=basic_voice')
    await expect(drawer(page).getByText('Step 1/3')).toBeVisible()
    expect(await noHorizontalScroll(page)).toBe(true)
  })

  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`in the ${colorScheme} theme`, () => {
      test.use({ colorScheme })

      test('shows the agents with the theme colors', async ({ page, mockApi }) => {
        mockAgents(mockApi, { profiles: { front_desk: ready() } })
        await page.goto('./agents/agents')

        const html = page.locator('html')
        if (colorScheme === 'dark') {
          await expect(html).toHaveClass(/\bdark\b/)
        } else {
          await expect(html).not.toHaveClass(/\bdark\b/)
        }
        const row = page.getByRole('grid', { name: 'Agents' }).getByRole('row', { name: /Front/ })
        await expect(row).toContainText('Published')
      })
    })
  }
})

test.describe('in Italian', () => {
  test.use({ locale: 'it-IT' })

  test('names the section and the tabs in Italian', async ({ page, mockApi, signedIn }) => {
    void signedIn
    mockAgents(mockApi)
    await page.goto('./agents/agents')

    await expect(page.getByRole('heading', { name: 'Agenti vocali', level: 1 })).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Schede' }).getByRole('button')).toHaveText([
      'Agenti',
      'Connessioni ai provider',
      'Attività',
    ])
  })
})
