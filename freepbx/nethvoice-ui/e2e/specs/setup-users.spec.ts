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
} from '../fixtures/mockApi'
import { mockTrunksApi } from './trunks-data'
import {
  CSV_IMPORT_ID,
  csvImportMock,
  csvImportStatus,
  enabledDevices,
  mainExtensionCalls,
  mockUsersApi,
  mockWrites,
  RAW_USERS,
  REST,
  usersResponse,
} from './users-data'

const extensionInput = (page: Page, name: string) =>
  page.getByRole('textbox', { name: `Extension of ${name}` })

const mockStep = (mockApi: MockApi, users: unknown = RAW_USERS, accounts?: unknown) => {
  mockUsersApi(mockApi, { users, accounts })
  mockTrunksApi(mockApi, { gateways: [] })
  mockApi.on('GET', `${REST_V2}/users`, usersResponse(users))
}

test.describe('setup: users and extensions', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockWizardState(mockApi, 1)
  })

  test('syncs the users and lists them with their extensions', async ({ page, mockApi }) => {
    mockStep(mockApi)
    await page.goto('./setup/users')

    await expect(page.getByText('Step 2/6')).toBeVisible()
    const progressFill = page.getByRole('progressbar', { name: 'Setup progress' }).locator('div')
    await expect(progressFill).not.toHaveAttribute('style')
    expect(
      await progressFill.evaluate(
        (fill) =>
          fill.getBoundingClientRect().width / fill.parentElement!.getBoundingClientRect().width,
      ),
    ).toBeCloseTo(2 / 6, 2)
    await expect(extensionInput(page, 'Anna Miller')).toHaveValue('300')
    await expect(extensionInput(page, 'Daniel Jones')).toHaveValue('')
    await expect(page.getByTestId('users-counter')).toHaveText(
      '2 out of 3 users configured with an extension',
    )
    expect(mockApi.callsTo('POST', `${REST_V2}/users/sync`)).toHaveLength(1)

    const header = page.getByRole('main').locator('div', {
      has: page.getByRole('heading', { name: 'Users and extensions', level: 1 }),
    })
    await expect(header.last().getByRole('button', { name: 'Create user' })).toBeVisible()
    await expect(header.last().getByRole('button', { name: 'Actions', exact: true })).toBeVisible()
    await expect(page.getByTestId('setup-user-a.miller')).toContainText('AM')
    await expect(
      page.getByTestId('setup-user-a.miller').locator('svg[data-icon="check"]'),
    ).toBeVisible()
    await expect(
      page.getByTestId('setup-user-d.jones').locator('svg[data-icon="check"]'),
    ).toHaveCount(0)

    await page.getByPlaceholder('Filter users').fill('jones')
    await expect(page.locator('[data-testid^="setup-user-"]')).toHaveCount(1)

    await page.getByPlaceholder('Filter users').fill('nothing matches')
    await expect(page.getByText('No users found')).toBeVisible()
    await expect(page.getByText('Try different or fewer words.')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filter' }).click()
    await expect(page.getByPlaceholder('Filter users')).toHaveValue('')
    await expect(page.locator('[data-testid^="setup-user-"]')).toHaveCount(3)
  })

  test('synchronizes the users once per session', async ({ page, mockApi }) => {
    mockStep(mockApi)
    mockWrites(mockApi)
    await page.goto('./setup/users')

    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(page).toHaveURL(/\/pbx\/setup\/trunks$/)
    await page.getByRole('button', { name: 'Previous', exact: true }).click()

    await expect(page).toHaveURL(/\/pbx\/setup\/users$/)
    await expect(extensionInput(page, 'Anna Miller')).toHaveValue('300')
    expect(mockApi.callsTo('POST', `${REST_V2}/users/sync`)).toHaveLength(1)
  })

  test('keeps Next disabled while the users are synchronizing', async ({ page, mockApi }) => {
    let running = true
    mockStep(mockApi)
    mockApi.on('GET', `${REST_V2}/users/sync/status`, () => v2({ running: running }))
    await page.goto('./setup/users')

    await expect(extensionInput(page, 'Anna Miller')).toHaveValue('300')
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()

    running = false
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeEnabled({
      timeout: 10_000,
    })
  })

  test('shows the empty state and keeps Next disabled', async ({ page, mockApi }) => {
    mockStep(mockApi, [])
    await page.goto('./setup/users')

    await expect(page.getByText('No users configured')).toBeVisible()
    await expect(page.getByText('Create users or import them from a CSV file.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create user' })).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Import users from CSV' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Actions', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
  })

  test('offers no CSV import with an external account provider', async ({ page, mockApi }) => {
    const external = v2({ manageable: false, reason: 'external' })
    mockStep(mockApi, [])
    mockApi.on('GET', `${REST_V2}/user-domain`, external)
    await page.goto('./setup/users')

    await expect(page.getByText('No users configured')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create user' })).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Import users from CSV' })).toHaveCount(0)

    mockStep(mockApi)
    mockApi.on('GET', `${REST_V2}/user-domain`, external)
    await page.reload()
    await page.getByRole('button', { name: 'Actions', exact: true }).click()
    await expect(page.getByRole('menuitem')).toHaveText(['Export users to CSV'])
  })

  test('reports a load error', async ({ page, mockApi }) => {
    mockStep(mockApi)
    mockApi.on('GET', `${REST_V2}/users`, { status: 500, json: { error: 'boom' } })
    await page.goto('./setup/users')

    await expect(page.getByText('Cannot retrieve users')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
  })

  test('keeps the users and the edited extensions when a refresh fails', async ({
    page,
    mockApi,
  }) => {
    let fail = false
    mockStep(mockApi)
    mockApi.on('GET', `${REST_V2}/users`, () =>
      fail ? { status: 500, json: { error: 'boom' } } : usersResponse(RAW_USERS),
    )
    await page.goto('./setup/users')
    await extensionInput(page, 'Anna Miller').fill('310')

    fail = true
    await page.clock.install()
    await page.clock.runFor(60_000)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

    await expect(page.getByText('Cannot retrieve users')).toBeVisible()
    await expect(extensionInput(page, 'Anna Miller')).toHaveValue('310')
  })

  test('validates the extensions inline', async ({ page, mockApi }) => {
    mockStep(mockApi)
    await page.goto('./setup/users')

    await extensionInput(page, 'Daniel Jones').fill('300')
    await expect(page.getByText('This extension is already assigned to another user')).toBeVisible()
    await extensionInput(page, 'Daniel Jones').fill('3o2')
    await expect(page.getByText('Enter a number from 2 to 6 digits')).toBeVisible()
    await extensionInput(page, 'Daniel Jones').fill('3')
    await expect(page.getByText('Enter a number from 2 to 6 digits')).toBeVisible()
    await extensionInput(page, 'Daniel Jones').fill('3000001')
    await expect(page.getByText('Enter a number from 2 to 6 digits')).toBeVisible()
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(extensionInput(page, 'Daniel Jones')).toBeFocused()
    expect(mainExtensionCalls(mockApi)).toHaveLength(0)
  })

  test('asks for at least one extension on Next', async ({ page, mockApi }) => {
    mockStep(mockApi, [
      { ...RAW_USERS[0], default_extension: 'none' },
      { ...RAW_USERS[1], default_extension: 'none' },
      RAW_USERS[2],
    ])
    await page.goto('./setup/users')

    await expect(page.getByTestId('users-counter')).toHaveText(
      '0 out of 3 users configured with an extension',
    )
    await page.getByPlaceholder('Filter users').fill('nothing matches')
    const next = page.getByRole('button', { name: 'Next', exact: true })
    await expect(next).toBeEnabled()
    await next.click()

    await expect(page.getByPlaceholder('Filter users')).toHaveValue('')
    await expect(page.getByText('Assign at least one extension to continue')).toHaveCount(1)
    await expect(
      page
        .getByTestId('setup-user-a.miller')
        .getByText('Assign at least one extension to continue'),
    ).toBeVisible()
    await expect(extensionInput(page, 'Anna Miller')).toBeFocused()
    expect(mainExtensionCalls(mockApi)).toHaveLength(0)
    expect(mockApi.callsTo('PUT', SETUP_PATH)).toHaveLength(0)

    await extensionInput(page, 'Daniel Jones').fill('302')
    await expect(page.getByText('Assign at least one extension to continue')).toHaveCount(0)
  })

  test('points to the users limit on Next instead of disabling it', async ({ page, mockApi }) => {
    mockStep(mockApi)
    mockApi.on(
      'GET',
      `${REST_V2}/license/user-limits`,
      v2({ configured: 2, limit: 2, configurable: 0 }),
    )
    await page.goto('./setup/users')

    await extensionInput(page, 'Daniel Jones').fill('302')
    await expect(page.getByText('Too many users with an extension')).toBeVisible()
    const next = page.getByRole('button', { name: 'Next', exact: true })
    await expect(next).toBeEnabled()
    await next.click()

    await expect(page.locator(':focus')).toContainText('Too many users with an extension')
    expect(mainExtensionCalls(mockApi)).toHaveLength(0)
  })

  test('configures the changed extensions with the defaults on Next', async ({ page, mockApi }) => {
    mockStep(mockApi)
    mockWrites(mockApi)
    await page.goto('./setup/users')

    await extensionInput(page, 'Daniel Jones').fill('302')
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page).toHaveURL(/\/pbx\/setup\/trunks$/)
    expect(mainExtensionCalls(mockApi)).toEqual([{ username: 'd.jones', extension: '302' }])
    expect(mockApi.callsTo('PUT', `${REST_V2}/users/d.jones/profile`)[0].body).toEqual({
      profile_id: 1,
    })
    expect(enabledDevices(mockApi, 'webrtc')).toEqual([{ extension: '302' }])
    expect(mockApi.callsTo('PUT', SETUP_PATH)[0].body).toEqual({
      step: 2,
    })
  })

  test('keeps the saved step of an installation that was on the VoIP trunks step', async ({
    page,
    mockApi,
  }) => {
    mockWizardState(mockApi, 3)
    mockStep(mockApi)
    mockWrites(mockApi)
    await page.goto('./setup/users')

    await expect(extensionInput(page, 'Anna Miller')).toHaveValue('300')
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page).toHaveURL(/\/pbx\/setup\/trunks$/)
    await expect(page.getByRole('heading', { name: 'Trunks', level: 1 })).toBeVisible()
    expect(mockApi.callsTo('PUT', SETUP_PATH).at(-1)?.body).toEqual({
      step: 3,
    })
  })

  test('writes nothing when the setup was completed in another session', async ({
    page,
    mockApi,
  }) => {
    mockStep(mockApi)
    mockWrites(mockApi)
    await page.goto('./setup/users')

    await expect(extensionInput(page, 'Anna Miller')).toHaveValue('300')
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeEnabled()
    mockApi.on('GET', SETUP_PATH, v2({ setup: { step: 13, in_progress: false } }))
    mockApi.allowUnmockedCalls()
    const writesBefore = mockApi.calls.filter((call) => call.method !== 'GET').length

    await extensionInput(page, 'Daniel Jones').fill('302')
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page).toHaveURL(/\/pbx\/dashboard$/)
    await expect(page.getByText('Setup already completed')).toBeVisible()
    expect(mockApi.calls.filter((call) => call.method !== 'GET')).toHaveLength(writesBefore)
  })

  test('stops with an error when the Base profile is missing', async ({ page, mockApi }) => {
    mockStep(mockApi)
    mockWrites(mockApi)
    mockApi.on('GET', `${REST_V2}/profiles`, v2({ profiles: [] }))
    await page.goto('./setup/users')

    await extensionInput(page, 'Daniel Jones').fill('302')
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    const toasts = page.getByTestId('toast-notifications')
    await expect(toasts.getByText('Cannot configure users')).toBeVisible()
    await expect(
      toasts.getByText(
        'Configuration stopped at Daniel Jones: The Base profile could not be found',
      ),
    ).toBeVisible()
    await expect(extensionInput(page, 'Daniel Jones')).toBeFocused()
    await expect(page).toHaveURL(/\/pbx\/setup\/users$/)
    expect(mockApi.callsTo('PUT', `${REST_V2}/users/:username/profile`)).toHaveLength(0)
    expect(mockApi.callsTo('PUT', SETUP_PATH)).toHaveLength(0)
  })

  test('keeps the extension of a configured user and removes it only from the menu', async ({
    page,
    mockApi,
  }) => {
    mockStep(mockApi)
    mockWrites(mockApi)
    await page.goto('./setup/users')

    await extensionInput(page, 'Christopher Davis').fill('')
    await expect(
      page.getByText('Enter an extension. To remove it, use Remove extension in the user menu.'),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(extensionInput(page, 'Christopher Davis')).toBeFocused()
    expect(mainExtensionCalls(mockApi)).toHaveLength(0)
    expect(mockApi.callsTo('PUT', SETUP_PATH)).toHaveLength(0)

    await page.getByRole('button', { name: 'Actions for d.jones' }).click()
    await expect(page.getByRole('menuitem', { name: 'Remove extension' })).toBeDisabled()
    await page.getByRole('button', { name: 'Actions for d.jones' }).click()
    await expect(page.getByRole('menuitem', { name: 'Remove extension' })).toHaveCount(0)

    await page.getByRole('button', { name: 'Actions for c.davis' }).click()
    await page.getByRole('menuitem', { name: 'Remove extension' }).click()
    const modal = page.getByRole('dialog', { name: 'Remove extension' })
    await expect(modal).toContainText('The extension 301 of Christopher Davis will be removed')
    await modal.getByTestId('delete-confirmation-input').fill('301')
    await modal.getByRole('button', { name: 'Remove extension' }).click()

    await expect(modal).toBeHidden()
    expect(mainExtensionCalls(mockApi)).toEqual([{ username: 'c.davis', extension: '' }])
  })

  test('changes the extension of a configured user without asking', async ({ page, mockApi }) => {
    mockStep(mockApi)
    mockWrites(mockApi)
    await page.goto('./setup/users')

    await extensionInput(page, 'Anna Miller').fill('310')
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page).toHaveURL(/\/pbx\/setup\/trunks$/)
    expect(mainExtensionCalls(mockApi)).toEqual([{ username: 'a.miller', extension: '310' }])
  })

  test('deletes a user from the card menu', async ({ page, mockApi }) => {
    let users = RAW_USERS
    mockStep(mockApi)
    mockApi
      .on('GET', `${REST_V2}/users`, () => usersResponse(users))
      .on('DELETE', `${REST_V2}/users/:username/account`, () => {
        users = users.filter((user) => user.username !== 'd.jones')
        return v2({ synchronized: true, cleaned: true })
      })
    await page.goto('./setup/users')

    await page.getByRole('button', { name: 'Actions for d.jones' }).click()
    await expect(page.getByRole('menuitem')).toHaveText(['Remove extension', 'Delete'])
    await page.getByRole('menuitem', { name: 'Delete' }).click()

    const modal = page.getByRole('dialog', { name: 'Delete user' })
    await expect(modal.getByTestId('delete-user-confirmation')).toContainText(
      'User Daniel Jones (d.jones) will be permanently deleted.',
    )
    await modal.getByTestId('delete-confirmation-input').fill('d.jones')
    await modal.getByRole('button', { name: 'Delete', exact: true }).click()

    await expect(page.getByTestId('toast-notifications').getByText('User deleted')).toBeVisible()
    await expect(page.getByTestId('setup-user-d.jones')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Actions for d.jones' })).toHaveCount(0)
    expect(mockApi.callsTo('DELETE', `${REST_V2}/users/d.jones/account`)).toHaveLength(1)
    expect(mainExtensionCalls(mockApi)).toHaveLength(0)
  })

  test('follows the account restrictions of the users page for Delete', async ({
    page,
    mockApi,
  }) => {
    mockStep(mockApi, RAW_USERS, [
      {
        username: 'c.davis',
        display_name: 'Christopher Davis',
        mail: '',
        locked: false,
        domain_admin: true,
      },
    ])
    await page.goto('./setup/users')

    await page.getByRole('button', { name: 'Actions for c.davis' }).click()
    await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeDisabled()
    await expect(page.getByTestId('account-restriction-c.davis')).toBeVisible()
    await page.keyboard.press('Escape')

    mockApi.on('GET', `${REST_V2}/user-domain`, v2({ manageable: false, reason: 'external' }))
    await page.reload()
    await page.getByRole('button', { name: 'Actions for c.davis' }).click()
    await expect(page.getByRole('menuitem')).toHaveText(['Remove extension'])
  })

  test('blocks the help and sign out controls while the users are configured', async ({
    page,
    mockApi,
  }) => {
    let release: () => void = () => undefined
    const pending = new Promise<void>((resolve) => (release = resolve))
    mockStep(mockApi)
    mockWrites(mockApi)
    mockApi.on('PUT', `${REST_V2}/users/:username/main-extension`, async () => {
      await pending
      return v2({ extension: '302' })
    })
    await page.goto('./setup/users')

    const signOut = page.locator('aside button', { hasText: 'Sign out' })
    const help = page.locator('aside a', { hasText: 'Need help?' })
    await expect(help).toHaveAttribute('target', '_blank')
    await expect(help).toContainText('(opens in a new tab)')
    await help.focus()
    await page.keyboard.press('Tab')
    await expect(signOut).toBeFocused()
    expect(await signOut.evaluate((element) => getComputedStyle(element).boxShadow)).not.toBe(
      'none',
    )

    await extensionInput(page, 'Daniel Jones').fill('302')
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(page.getByText('Configuring users')).toBeVisible()
    await expect
      .poll(() => signOut.evaluate((element) => element.closest('[inert]') !== null))
      .toBe(true)
    await signOut.click({ force: true })
    expect(mockApi.callsTo('GET', `${REST}/logout`)).toHaveLength(0)

    release()
    await expect(page).toHaveURL(/\/pbx\/setup\/trunks$/)
    expect(mockApi.callsTo('GET', `${REST}/logout`)).toHaveLength(0)
  })

  test('reports a failed synchronization with the account provider', async ({ page, mockApi }) => {
    let failing = true
    mockStep(mockApi)
    mockApi.on('POST', `${REST_V2}/users/sync`, () =>
      failing ? v2Error(500, 'internal_error') : v2({ started: true }, 202),
    )
    await page.goto('./setup/users')

    const warning = page.getByText('Cannot synchronize the users')
    await expect(warning).toBeVisible()
    await expect(extensionInput(page, 'Anna Miller')).toHaveValue('300')

    failing = false
    await page.getByRole('button', { name: 'Retry' }).click()

    await expect(warning).toHaveCount(0)
    expect(mockApi.callsTo('POST', `${REST_V2}/users/sync`)).toHaveLength(2)
  })

  test('stays on the step and marks the extension that failed', async ({ page, mockApi }) => {
    let release = () => {}
    const pending = new Promise<void>((resolve) => (release = resolve))
    mockStep(mockApi)
    mockWrites(mockApi).on('PUT', `${REST_V2}/users/:username/main-extension`, async () => {
      await pending
      return v2Error(400, 'validation_error', [{ key: 'extension', message: 'in_use' }])
    })
    await page.goto('./setup/users')

    await extensionInput(page, 'Daniel Jones').fill('302')
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page.getByTestId('configuring-users')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Users and extensions' })).toHaveCount(0)
    release()

    const toasts = page.getByTestId('toast-notifications')
    await expect(toasts.getByText('Cannot configure users')).toBeVisible()
    await expect(toasts.getByText('Configuration stopped at Daniel Jones:')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Users and extensions' })).toBeVisible()
    await expect(page.getByText('Request failed')).toHaveCount(0)
    await expect(page.getByText('This extension is already in use')).toBeVisible()
    await expect(extensionInput(page, 'Daniel Jones')).toHaveValue('302')
    await expect(extensionInput(page, 'Daniel Jones')).toBeFocused()
    await expect(page).toHaveURL(/\/pbx\/setup\/users$/)
    expect(mockApi.callsTo('PUT', SETUP_PATH)).toHaveLength(0)
  })

  test('marks the extension that the server could not assign and does not count it', async ({
    page,
    mockApi,
  }) => {
    mockStep(mockApi)
    mockWrites(mockApi).on(
      'PUT',
      `${REST_V2}/users/:username/main-extension`,
      v2Error(500, 'internal_error'),
    )
    await page.goto('./setup/users')

    const card = page.getByTestId('setup-user-d.jones')
    const extension = extensionInput(page, 'Daniel Jones')
    await extension.fill('302')
    await expect(card.locator('svg[data-icon="check"]')).toHaveCount(1)
    await expect(page.getByTestId('users-counter')).toHaveText(
      '3 out of 3 users configured with an extension',
    )
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(
      page.getByTestId('toast-notifications').getByText('Cannot configure users'),
    ).toBeVisible()
    await expect(card.getByText('Cannot assign the extension')).toBeVisible()
    await expect(extension).toHaveValue('302')
    await expect(extension).toHaveAttribute('aria-invalid', 'true')
    await expect(extension).toBeFocused()
    await expect(card.locator('svg[data-icon="check"]')).toHaveCount(0)
    await expect(page.getByTestId('users-counter')).toHaveText(
      '2 out of 3 users configured with an extension',
    )
    await expect(page).toHaveURL(/\/pbx\/setup\/users$/)

    await extension.fill('303')
    await expect(card.getByText('Cannot assign the extension')).toHaveCount(0)
    await expect(extension).not.toHaveAttribute('aria-invalid', 'true')
    await expect(card.locator('svg[data-icon="check"]')).toHaveCount(1)
  })

  for (const width of [1440, 768]) {
    test(`keeps the toasts above the actions of the step at ${width} px`, async ({
      page,
      mockApi,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      mockStep(mockApi)
      mockWrites(mockApi).on(
        'PUT',
        `${REST_V2}/users/:username/main-extension`,
        v2Error(500, 'internal_error'),
      )
      await page.goto('./setup/users')

      await extensionInput(page, 'Daniel Jones').fill('302')
      await page.getByRole('button', { name: 'Next', exact: true }).click()

      const toast = page
        .getByTestId('toast-notifications')
        .getByText('Cannot configure users')
        .locator('xpath=ancestor::*[contains(@class, "shadow")][1]')
      await expect(toast).toBeVisible()
      const create = page.getByRole('button', { name: 'Create user' })
      await expect(create).toBeVisible()
      const toastBox = (await toast.boundingBox())!
      const createBox = (await create.boundingBox())!
      expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(createBox.y)
    })
  }

  test('shows a toast when the step cannot be saved after the users', async ({ page, mockApi }) => {
    mockStep(mockApi)
    mockWrites(mockApi).on('PUT', SETUP_PATH, {
      status: 500,
      json: { message: 'boom' },
    })
    await page.goto('./setup/users')

    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page.getByText('Cannot save the setup progress')).toBeVisible()
    await expect(page.getByText('Cannot configure users')).toHaveCount(0)
    await expect(page).toHaveURL(/\/pbx\/setup\/users$/)
  })

  test('creates a user with its extension and keeps it after a reload', async ({
    page,
    mockApi,
  }) => {
    let created: object | undefined
    mockStep(mockApi)
    mockWrites(mockApi)
    csvImportMock(mockApi, csvImportStatus('completed', 100))
    mockApi
      .on('GET', `${REST_V2}/users`, () =>
        usersResponse(created ? [...RAW_USERS, created] : RAW_USERS),
      )
      .on('POST', `${REST_V2}/users/imports`, (request) => {
        const csv = Buffer.from((request.body as { file: string }).file, 'base64').toString()
        created = {
          ...RAW_USERS[2],
          id: '14',
          username: 'e.johnson',
          displayname: 'Emma Johnson',
          default_extension: csv.split(',')[2].replaceAll('"', '') || 'none',
          profile: null,
        }
        return v2({ id: CSV_IMPORT_ID }, 202)
      })
      .on('PUT', `${REST_V2}/main-extensions/:extension/devices/:type`, (request) => {
        const extension = request.path.split('/').at(-3) ?? ''
        created = created && {
          ...created,
          devices: [{ ...RAW_USERS[0].devices[0], id: 9, extension: `9${extension}` }],
        }
        return v2({ extension: `9${extension}` })
      })
    await page.goto('./setup/users')

    await page.getByRole('button', { name: 'Create user' }).click()
    const drawer = page.getByRole('dialog', { name: 'Create user' })
    await expect(drawer.getByRole('combobox', { name: 'Profile' })).toHaveCount(0)
    await drawer.getByRole('textbox', { name: 'Username' }).fill('e.johnson')
    await drawer.getByRole('textbox', { name: 'First name', exact: true }).fill('Emma')
    await drawer.getByRole('textbox', { name: 'Last name' }).fill('Johnson')
    await drawer.getByLabel('Password', { exact: true }).fill('Secret,123')
    await drawer.getByLabel('Confirm password').fill('Secret,123')
    await drawer.getByRole('textbox', { name: 'Extension' }).fill('301')
    await drawer.getByRole('button', { name: 'Create' }).click()
    await expect(
      drawer.getByText('This extension is already assigned to another user'),
    ).toBeVisible()

    await drawer.getByRole('textbox', { name: 'Extension' }).fill('305')
    await drawer.getByRole('button', { name: 'Create' }).click()

    await expect(page.getByText('User created')).toBeVisible({ timeout: 15_000 })
    const file = mockApi.callsTo('POST', `${REST_V2}/users/imports`)[0].body as { file: string }
    expect(Buffer.from(file.file, 'base64').toString()).toBe(
      '"e.johnson","Emma Johnson","305","Secret,123"\r\n',
    )
    expect(mockApi.callsTo('PUT', `${REST_V2}/users/e.johnson/profile`)[0].body).toEqual({
      profile_id: 1,
    })
    expect(enabledDevices(mockApi, 'webrtc')).toEqual([{ extension: '305' }])
    await expect(extensionInput(page, 'Emma Johnson')).toHaveValue('305')

    await page.reload()

    await expect(extensionInput(page, 'Emma Johnson')).toHaveValue('305')
    await expect(page.getByTestId('users-counter')).toHaveText(
      '3 out of 4 users configured with an extension',
    )
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect(page).toHaveURL(/\/pbx\/setup\/trunks$/)
    expect(mainExtensionCalls(mockApi)).toHaveLength(0)
    expect(enabledDevices(mockApi, 'webrtc')).toEqual([{ extension: '305' }])
  })

  test('does not create a user with an extension when the Base profile is missing', async ({
    page,
    mockApi,
  }) => {
    mockStep(mockApi)
    mockWrites(mockApi)
    mockApi
      .on('GET', `${REST_V2}/profiles`, v2({ profiles: [] }))
      .on('POST', `${REST_V2}/users/imports`, v2({ id: CSV_IMPORT_ID }, 202))
    await page.goto('./setup/users')

    await page.getByRole('button', { name: 'Create user' }).click()
    const drawer = page.getByRole('dialog', { name: 'Create user' })
    await drawer.getByRole('textbox', { name: 'Username' }).fill('e.johnson')
    await drawer.getByRole('textbox', { name: 'First name', exact: true }).fill('Emma')
    await drawer.getByRole('textbox', { name: 'Last name' }).fill('Johnson')
    await drawer.getByLabel('Password', { exact: true }).fill('Secret,123')
    await drawer.getByLabel('Confirm password').fill('Secret,123')
    await drawer.getByRole('textbox', { name: 'Extension' }).fill('305')
    await drawer.getByRole('button', { name: 'Create' }).click()

    await expect(drawer.getByText('The Base profile could not be found')).toBeVisible()
    await expect(drawer.getByRole('textbox', { name: 'Extension' })).toBeFocused()
    expect(mockApi.callsTo('POST', `${REST_V2}/users/imports`)).toHaveLength(0)
  })
})

test.describe('setup: Previous moves the saved progress back', () => {
  const WIZARD = SETUP_PATH

  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockWizardState(mockApi, 2)
    mockStep(mockApi)
  })

  test('saves the previous step and resumes there after a reload', async ({ page, mockApi }) => {
    await page.goto('./setup/trunks')
    await expect(page.getByText('Step 3/6')).toBeVisible()

    await page.getByRole('button', { name: 'Previous', exact: true }).click()

    await expect(page).toHaveURL(/\/pbx\/setup\/users$/)
    await expect(page.getByText('Step 2/6')).toBeVisible()
    expect(mockApi.callsTo('PUT', WIZARD).map((call) => call.body)).toEqual([{ step: 1 }])

    await page.goto('./setup/trunks')
    await expect(page).toHaveURL(/\/pbx\/setup\/users$/)

    await page.goto('./setup')
    await page.getByRole('button', { name: 'Start setup' }).click()

    await expect(page).toHaveURL(/\/pbx\/setup\/users$/)
    await expect(
      page.getByRole('heading', { name: 'Users and extensions', level: 1 }),
    ).toBeFocused()
    expect(mockApi.callsTo('PUT', WIZARD)).toHaveLength(1)
  })

  test('does not go back once the setup was completed in another session', async ({
    page,
    mockApi,
  }) => {
    mockApi.allowUnmockedCalls()
    await page.goto('./setup/trunks')
    await expect(page.getByText('Step 3/6')).toBeVisible()
    mockWizardState(mockApi, 13, false)

    await page.getByRole('button', { name: 'Previous', exact: true }).click()

    await expect(page).toHaveURL(/\/pbx\/dashboard$/)
    await expect(page.getByText('Setup already completed')).toBeVisible()
    expect(mockApi.callsTo('PUT', WIZARD)).toHaveLength(0)
  })

  test('stays on the step and shows the error when the progress cannot be saved', async ({
    page,
    mockApi,
  }) => {
    let release: () => void = () => undefined
    const saved = new Promise<void>((resolve) => {
      release = resolve
    })
    mockApi.on('PUT', WIZARD, async () => {
      await saved
      return { status: 500, json: { message: 'boom' } }
    })
    await page.goto('./setup/trunks')
    await expect(page.getByText('Step 3/6')).toBeVisible()

    await page.getByRole('button', { name: 'Previous', exact: true }).click()

    await expect(page.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
    release()

    await expect(page.getByRole('main').getByText('Cannot save the setup progress')).toBeVisible()
    await expect(page.getByTestId('toast-notifications')).not.toContainText('Cannot save')
    await expect(page).toHaveURL(/\/pbx\/setup\/trunks$/)
    await expect(page.getByRole('button', { name: 'Previous', exact: true })).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeEnabled()
    expect(mockApi.callsTo('PUT', WIZARD)[0].body).toEqual({ step: 1 })
  })
})
