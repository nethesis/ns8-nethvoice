//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import {
  expect,
  mockPermissions,
  REST_V2,
  test,
  type MockApi,
  v2,
  v2Error,
  v2Invalid,
} from '../fixtures/mockApi'

const KEYS_PATH = `${REST_V2}/me/api-keys`
const TOKEN = `nvk_${'a1b2c3d4e5'.repeat(3)}.${'f0e1d2c3b4'.repeat(6)}`

type Key = {
  id: string
  name: string
  key_public: string
  mode: 'read' | 'write'
  expires_at: string
  last_used_at: string | null
  last_used_ip: string | null
  revoked_at: string | null
  created_at: string
}

let nextId = 0

const key = (name: string, overrides: Partial<Key> = {}): Key => ({
  id: `00000000-0000-4000-8000-${String((nextId += 1)).padStart(12, '0')}`,
  name,
  key_public: `${name.toLowerCase().padEnd(12, 'x').slice(0, 12)}${'0'.repeat(18)}`,
  mode: 'read',
  expires_at: '2099-01-01T00:00:00Z',
  last_used_at: null,
  last_used_ip: null,
  revoked_at: null,
  created_at: '2026-11-01T00:00:00Z',
  ...overrides,
})

const mockKeys = (mockApi: MockApi, initial: Key[] = []) => {
  const keys = [...initial]

  mockApi
    .on('GET', KEYS_PATH, () => v2({ api_keys: keys }))
    .on('POST', KEYS_PATH, (request) => {
      const body = request.body as { name: string; mode: 'read' | 'write' }
      const created = key(body.name, { mode: body.mode, key_public: TOKEN.slice(4, 34) })
      keys.unshift(created)
      return v2({ api_key: { ...created, token: TOKEN } }, 201)
    })
    .on('PATCH', `${KEYS_PATH}/:id`, (request) => {
      const found = keys.find((item) => request.path.endsWith(item.id))
      if (!found) {
        return v2Error(404, 'not_found')
      }
      found.revoked_at ??= '2026-11-30T10:00:00Z'
      return v2({ api_key: found })
    })
    .on('DELETE', `${KEYS_PATH}/:id`, (request) => {
      const index = keys.findIndex((item) => request.path.endsWith(item.id))
      if (index < 0) {
        return v2Error(404, 'not_found')
      }
      keys.splice(index, 1)
      return v2()
    })
  return keys
}

test.describe('account, API keys', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockApi
      .on('GET', `${REST_V2}/me/two-factor`, v2({ two_factor: { enabled: false } }))
      .on('GET', `${REST_V2}/me/password`, v2({ password: { manageable: true, reason: null } }))
  })

  test('shows the General and API keys tabs of the account', async ({ page, mockApi }) => {
    mockKeys(mockApi)
    await page.goto('./account')

    await expect(page.getByRole('button', { name: 'General' })).toBeVisible()
    await page.getByRole('button', { name: 'API keys' }).click()

    await expect(page).toHaveURL(/\/account\/api-keys$/)
    await expect(page.getByText('No API keys configured')).toBeVisible()
    await expect(page.getByText("You haven't created any API keys yet.")).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Filter API keys' })).toHaveCount(0)
  })

  test('shows the API keys to an administrator with one section', async ({ page, mockApi }) => {
    mockPermissions(mockApi, ['users'], 'alice')
    mockKeys(mockApi)
    await page.goto('./account/api-keys')

    await expect(page.getByRole('heading', { name: 'API keys' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'General' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Settings', exact: true })).toHaveCount(0)
    expect(mockApi.callsTo('GET', `${REST_V2}/settings/language`)).toHaveLength(0)
  })

  test('opens the API keys of the account from the previous address', async ({ page, mockApi }) => {
    mockKeys(mockApi)
    await page.goto('./settings/api-keys')

    await expect(page).toHaveURL(/\/pbx\/account\/api-keys$/)
    await expect(page.getByText('No API keys configured')).toBeVisible()
  })

  test('offers only read-only keys to a read-only administrator', async ({ page, mockApi }) => {
    mockPermissions(mockApi, ['users', 'phones'], 'viewer', ['users', 'phones'])
    mockKeys(mockApi)
    await page.goto('./account/api-keys')
    await page.getByRole('button', { name: 'Create API key' }).click()

    const drawer = page.getByRole('dialog')
    await expect(drawer.getByRole('radio', { name: /^Read-only/ })).toBeChecked()
    await expect(drawer.getByRole('radio', { name: /^Read and write/ })).toHaveCount(0)
    await drawer.getByRole('textbox', { name: 'Name' }).fill('Monitor')
    await drawer.getByLabel('Account password').fill('Invented,pass1')
    await drawer.getByRole('button', { name: 'Create' }).click()

    await expect(drawer.getByText('API key created')).toBeVisible()
    expect(mockApi.callsTo('POST', KEYS_PATH)[0].body).toMatchObject({ mode: 'read' })
  })

  test('offers both modes to an administrator with a writable section', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['users', 'phones'], 'mixed', ['phones'])
    mockKeys(mockApi)
    await page.goto('./account/api-keys')
    await page.getByRole('button', { name: 'Create API key' }).click()

    const drawer = page.getByRole('dialog')
    await expect(drawer.getByRole('radio', { name: /^Read and write/ })).toBeVisible()
  })

  test('shows the refusal of a write key under the access', async ({ page, mockApi }) => {
    mockKeys(mockApi)
    mockApi.on(
      'POST',
      KEYS_PATH,
      v2Error(400, 'validation_error', [{ key: 'mode', message: 'write_not_allowed' }]),
    )
    await page.goto('./account/api-keys')
    await page.getByRole('button', { name: 'Create API key' }).click()

    const drawer = page.getByRole('dialog')
    await drawer.getByRole('textbox', { name: 'Name' }).fill('CRM')
    await drawer.getByText('Read and write', { exact: true }).click()
    await drawer.getByLabel('Account password').fill('Invented,pass1')
    await drawer.getByRole('button', { name: 'Create' }).click()

    await expect(
      drawer.getByText('Your access is read-only, so you can create only read-only keys'),
    ).toBeVisible()
  })

  test('creates a key, shows it once and copies it', async ({ page, mockApi, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    mockKeys(mockApi)
    await page.goto('./account/api-keys')
    await page.getByRole('button', { name: 'Create API key' }).click()

    const drawer = page.getByRole('dialog')
    await expect(drawer.getByRole('textbox', { name: 'Name' })).toBeFocused()
    await drawer.getByRole('button', { name: 'Create' }).click()
    await expect(drawer.getByText('Enter a name')).toBeVisible()
    await expect(drawer.getByText('Enter your account password')).toBeVisible()
    expect(mockApi.callsTo('POST', KEYS_PATH)).toHaveLength(0)

    await drawer.getByRole('textbox', { name: 'Name' }).fill(' CRM integration ')
    await drawer.getByText('Read and write', { exact: true }).click()
    await drawer.getByRole('spinbutton', { name: 'Expires in (days)' }).fill('30')
    await drawer.getByLabel('Account password').fill('Invented,pass1')
    await drawer.getByRole('button', { name: 'Create' }).click()

    await expect(drawer.getByText('API key created')).toBeVisible()
    expect(mockApi.callsTo('POST', KEYS_PATH)[0].body).toEqual({
      name: 'CRM integration',
      mode: 'write',
      expires_in_days: 30,
      password: 'Invented,pass1',
    })
    await expect(drawer.getByTestId('api-key-token')).toHaveText('************************')
    await expect(drawer.getByText("You won't see this key again")).toBeVisible()
    await drawer.getByRole('button', { name: 'Show key' }).click()
    await expect(drawer.getByTestId('api-key-token')).toHaveText(TOKEN)

    await drawer.getByRole('button', { name: 'Copy and close' }).click()
    await expect(page.getByText('The API key has been copied to your clipboard')).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(TOKEN)
    await expect(page.getByTestId('api-key-row')).toHaveCount(1)
    await expect(page.getByTestId('api-key-row')).toContainText('CRM integration')
    await expect(page.getByTestId('api-key-row')).toContainText('nvk_a1b2c3d4e5a1…')
    await expect(page.getByTestId('api-key-row')).toContainText('Read and write')
    await expect(page.getByTestId('api-key-row')).not.toContainText(TOKEN)
  })

  test('shows a wrong password under the field and stays on the form', async ({
    page,
    mockApi,
  }) => {
    mockKeys(mockApi)
    let answer = () => undefined as void
    const answered = new Promise<void>((resolve) => {
      answer = resolve
    })
    mockApi.on('POST', KEYS_PATH, async () => {
      await answered
      return v2Error(400, 'validation_error', [{ key: 'password', message: 'incorrect_password' }])
    })
    await page.goto('./account/api-keys')
    await page.getByRole('button', { name: 'Create API key' }).click()
    const drawer = page.getByRole('dialog')
    await drawer.getByRole('textbox', { name: 'Name' }).fill('CRM')
    await drawer.getByLabel('Account password').fill('wrong')
    await drawer.getByRole('button', { name: 'Create' }).click()

    await expect(drawer.getByRole('button', { name: 'Create' })).toBeDisabled()
    await expect(drawer.getByText('Step 1/2')).toBeVisible()
    await expect(drawer.getByText('Step 2/2')).toHaveCount(0)
    await expect(drawer.getByLabel('Account password')).toHaveValue('wrong')
    answer()

    await expect(drawer.getByText('Incorrect password')).toBeVisible()
    await expect(drawer.getByText('Step 2/2')).toHaveCount(0)
    await expect(drawer.getByLabel('Account password')).toBeFocused()
    await expect(page).toHaveURL(/\/account\/api-keys$/)
    expect(mockApi.callsTo('DELETE', `${REST_V2}/sessions/current`)).toHaveLength(0)
  })

  test('shows a name already used by an active key on the name field', async ({
    page,
    mockApi,
  }) => {
    mockKeys(mockApi, [key('Deploy')])
    mockApi.on(
      'POST',
      KEYS_PATH,
      v2Invalid(
        [{ key: 'name', message: 'already_exists', value: 'deploy' }],
        'an active api key with this name already exists',
      ),
    )
    await page.goto('./account/api-keys')
    await page.getByRole('button', { name: 'Create API key' }).click()
    const drawer = page.getByRole('dialog')
    await drawer.getByRole('textbox', { name: 'Name' }).fill('deploy')
    await drawer.getByLabel('Account password').fill('Invented,pass1')
    await drawer.getByRole('button', { name: 'Create' }).click()

    await expect(
      drawer.getByText('You already have an active API key with this name'),
    ).toBeVisible()
    await expect(drawer.getByRole('textbox', { name: 'Name' })).toBeFocused()
    await expect(drawer.getByText('Cannot create API key')).toBeHidden()
  })

  test('explains the limit of active keys', async ({ page, mockApi }) => {
    mockKeys(mockApi)
    mockApi.on('POST', KEYS_PATH, {
      status: 409,
      json: {
        code: 409,
        message: 'You have reached the maximum number of API keys',
        data: { type: 'max_keys_reached', details: { limit: 5 } },
      },
    })
    await page.goto('./account/api-keys')
    await page.getByRole('button', { name: 'Create API key' }).click()
    const drawer = page.getByRole('dialog')
    await drawer.getByRole('textbox', { name: 'Name' }).fill('Sixth')
    await drawer.getByLabel('Account password').fill('Invented,pass1')
    await drawer.getByRole('button', { name: 'Create' }).click()

    await expect(drawer.getByText('Cannot create API key')).toBeVisible()
    await expect(
      drawer.getByText(
        'You have reached the maximum number of API keys (5). Revoke one to create a new key.',
      ),
    ).toBeVisible()
  })

  test('lists active, expired and revoked keys and revokes only an active one', async ({
    page,
    mockApi,
  }) => {
    mockKeys(mockApi, [
      key('Revoked', { revoked_at: '2026-11-10T00:00:00Z' }),
      key('Expired', { expires_at: '2026-11-02T00:00:00Z' }),
      key('Billing', { mode: 'write', last_used_at: '2026-11-29T08:00:00Z' }),
    ])
    await page.clock.setFixedTime(new Date('2026-12-01T12:00:00Z'))
    await page.goto('./account/api-keys')

    const rows = page.getByTestId('api-key-row')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText('Billing')
    await expect(rows.nth(0)).toContainText('Active')
    await expect(rows.nth(1)).toContainText('Expired')
    await expect(rows.nth(1)).toContainText('Never')
    await expect(rows.nth(2)).toContainText('Revoked')
    await expect(rows.nth(2).getByTestId('api-key-expiry')).toHaveText(
      /^Revoked on Nov 10, 2026.*3 weeks ago$/,
    )
    await expect(rows.nth(0).getByTestId('api-key-expiry')).toHaveText(/^In \d+ years/)
    await expect(page.getByRole('button', { name: /^Revoke/ })).toHaveCount(1)

    await page.getByRole('textbox', { name: 'Filter API keys' }).fill('nothing')
    await expect(page.getByText('No API keys found')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filter' }).click()
    await expect(rows).toHaveCount(3)

    await page.getByRole('button', { name: 'Revoke Billing' }).click()
    const modal = page.getByRole('dialog')
    await expect(modal.getByText('Revoke API key')).toBeVisible()
    await expect(
      modal.getByText(
        'API key Billing will be revoked and stop working immediately. This cannot be undone.',
      ),
    ).toBeVisible()
    await modal.getByRole('button', { name: 'Revoke' }).click()

    await expect(page.getByText('API key Billing has been revoked')).toBeVisible()
    expect(mockApi.callsTo('PATCH', `${KEYS_PATH}/:id`)).toHaveLength(1)
    expect(mockApi.callsTo('PATCH', `${KEYS_PATH}/:id`)[0].body).toEqual({ revoked: true })
    await expect(page.getByRole('button', { name: /^Revoke/ })).toHaveCount(0)
  })

  test('keeps the keys on screen when the revocation fails', async ({ page, mockApi }) => {
    mockKeys(mockApi, [key('Billing')])
    mockApi.on('PATCH', `${KEYS_PATH}/:id`, v2Error(404, 'not_found', [], 'API key not found'))
    await page.goto('./account/api-keys')
    await page.getByRole('button', { name: 'Revoke Billing' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click()

    await expect(page.getByRole('dialog').getByText('Cannot revoke API key')).toBeVisible()
    await expect(page.getByTestId('api-key-row')).toHaveCount(1)
  })

  test('removes a revoked or expired key after confirmation, never an active one', async ({
    page,
    mockApi,
  }) => {
    mockKeys(mockApi, [
      key('Revoked', { revoked_at: '2026-11-10T00:00:00Z' }),
      key('Expired', { expires_at: '2026-11-02T00:00:00Z' }),
      key('Billing'),
    ])
    await page.goto('./account/api-keys')

    const rows = page.getByTestId('api-key-row')
    await expect(rows).toHaveCount(3)
    await expect(
      rows.filter({ hasText: 'Billing' }).getByRole('button', { name: /^Remove/ }),
    ).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Remove/ })).toHaveCount(2)

    await page.getByRole('button', { name: 'Remove Revoked' }).click()
    const modal = page.getByRole('dialog')
    await expect(modal.getByText('Remove API key')).toBeVisible()
    await expect(
      modal.getByText(
        'API key Revoked will be removed from the list. It no longer works: its activity stays in the audit log.',
      ),
    ).toBeVisible()
    await modal.getByRole('button', { name: 'Remove' }).click()

    await expect(page.getByText('API key Revoked has been removed')).toBeVisible()
    await expect(rows).toHaveCount(2)
    expect(mockApi.callsTo('DELETE', `${KEYS_PATH}/:id`)).toHaveLength(1)
    expect(mockApi.callsTo('PATCH', `${KEYS_PATH}/:id`)).toHaveLength(0)

    await page.getByRole('button', { name: 'Remove Expired' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
    await expect(rows).toHaveCount(1)
    await expect(rows.nth(0)).toContainText('Billing')
  })

  test('keeps the key on screen when the removal fails', async ({ page, mockApi }) => {
    mockKeys(mockApi, [key('Old', { revoked_at: '2026-11-10T00:00:00Z' })])
    mockApi.on(
      'DELETE',
      `${KEYS_PATH}/:id`,
      v2Error(409, 'key_active', [], 'Revoke the API key before removing it'),
    )
    await page.goto('./account/api-keys')
    await page.getByRole('button', { name: 'Remove Old' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()

    await expect(page.getByRole('dialog').getByText('Cannot remove API key')).toBeVisible()
    await expect(page.getByTestId('api-key-row')).toHaveCount(1)
  })
})
