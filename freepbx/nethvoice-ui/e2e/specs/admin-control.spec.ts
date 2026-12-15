//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Locator, Page } from '@playwright/test'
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

type Admin = {
  username: string
  display_name: string | null
  source: 'administrator' | 'granted'
  permissions: string[]
  read_only: boolean
  two_factor_required: boolean
  two_factor_enabled: boolean | null
  locked: boolean | null
  exists: boolean | null
  has_extension?: boolean | null
  editable: boolean
  removable: boolean
}

const granted = (
  username: string,
  displayName: string | null,
  permissions: string[],
  overrides: Partial<Admin> = {},
): Admin => ({
  username,
  display_name: displayName,
  source: 'granted',
  permissions,
  read_only: false,
  two_factor_required: false,
  two_factor_enabled: false,
  locked: false,
  exists: true,
  editable: true,
  removable: true,
  ...overrides,
})

const ADMINISTRATOR: Admin = granted('admin', 'NethVoice administrator', ['superadmin'], {
  source: 'administrator',
  two_factor_required: true,
  two_factor_enabled: true,
  editable: false,
  removable: false,
})

const ADMINS: Admin[] = [
  ADMINISTRATOR,
  granted('a.miller', 'Anna Miller', ['users', 'phones'], { two_factor_enabled: true }),
  granted('b.smith', 'Bob Smith', ['full_access'], {
    locked: true,
    read_only: true,
    two_factor_required: true,
  }),
  granted('g.white', null, ['routes'], { exists: false, two_factor_enabled: null }),
]

const CANDIDATES = [
  { username: 'c.davis', display_name: 'Christopher Davis', locked: false },
  { username: 'e.brown', display_name: 'Emma Brown', locked: true },
]

type ControlOptions = {
  manageable?: boolean
  reason?: 'external' | 'unavailable' | null
  storeAvailable?: boolean
  admins?: Admin[]
}

const mockAdminsApi = (mockApi: MockApi, options: ControlOptions = {}) => {
  let admins = (options.admins ?? ADMINS).map((admin) => ({ ...admin }))

  mockApi
    .on('GET', `${REST_V2}/admins`, () =>
      v2({
        access_control: {
          admins,
          manageable: options.manageable ?? true,
          reason: options.reason ?? null,
          store_available: options.storeAvailable ?? true,
        },
      }),
    )
    .on('GET', `${REST_V2}/admins/candidates`, (request) => {
      const search = (request.query.get('search') ?? '').toLowerCase()
      return v2({
        candidates: CANDIDATES.filter(
          (candidate) =>
            candidate.username.includes(search) ||
            candidate.display_name.toLowerCase().includes(search),
        ),
        truncated: false,
      })
    })
    .on('POST', `${REST_V2}/admins`, (request) => {
      const body = request.body as {
        username: string
        permissions: string[]
        read_only: boolean
        two_factor_required: boolean
        account?: { display_name: string }
      }
      const candidate = CANDIDATES.find((item) => item.username === body.username)
      const admin = granted(
        body.username,
        body.account?.display_name ?? candidate?.display_name ?? null,
        body.permissions,
        { read_only: body.read_only, two_factor_required: body.two_factor_required },
      )
      admins = [...admins, admin]
      return v2({ admin }, 201)
    })
    .on('PUT', `${REST_V2}/admins/:username`, (request) => {
      const username = decodeURIComponent(request.path.split('/').at(-1) ?? '')
      const body = request.body as {
        permissions: string[]
        read_only: boolean
        two_factor_required: boolean
      }
      admins = admins.map((admin) => (admin.username === username ? { ...admin, ...body } : admin))
      return v2({ admin: admins.find((admin) => admin.username === username) })
    })
    .on('DELETE', `${REST_V2}/admins/:username`, (request) => {
      const username = decodeURIComponent(request.path.split('/').at(-1) ?? '')
      admins = admins.filter((admin) => admin.username !== username)
      return v2(null)
    })
    .on('DELETE', `${REST_V2}/admins/:username/two-factor`, (request) => {
      const username = decodeURIComponent(request.path.split('/').at(-2) ?? '')
      admins = admins.map((admin) =>
        admin.username === username ? { ...admin, two_factor_enabled: false } : admin,
      )
      return v2(null)
    })
  return mockApi
}

const table = (page: Page) => page.getByRole('grid', { name: 'Users with access', exact: true })

const row = (page: Page, username: string) => page.getByTestId(`admin-${username}`)

const toasts = (page: Page) => page.getByTestId('toast-notifications')

const NEW_PASSWORD = 'Invented-Secret-42!'

const openGrant = async (page: Page) => {
  await page.goto('./admin-control')
  await page.getByRole('button', { name: 'Grant access' }).click()
  return page.getByRole('dialog', { name: 'Grant access' })
}

const fillNewUser = async (drawer: Locator) => {
  await drawer.getByRole('textbox', { name: 'Username' }).fill('z.hart')
  await drawer.getByRole('textbox', { name: 'First name', exact: true }).fill('Zoe')
  await drawer.getByRole('textbox', { name: 'Last name' }).fill('Hart')
  await drawer.getByLabel('Password', { exact: true }).fill(NEW_PASSWORD)
  await drawer.getByLabel('Confirm password').fill(NEW_PASSWORD)
}

const pickUser = async (page: Page, search: string, name: RegExp) => {
  const combobox = page.getByRole('combobox', { name: 'User' })
  await combobox.click()
  await combobox.fill(search)
  await page.getByRole('option', { name }).click()
}

test.describe('admin control', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockAdminsApi(mockApi)
  })

  test('lists the administrator first, then the users with access', async ({ page }) => {
    await page.goto('./admin-control')

    await expect(page.getByRole('heading', { name: 'Access control', level: 1 })).toBeVisible()
    await expect(table(page).getByRole('row')).toHaveCount(ADMINS.length + 1)
    await expect(table(page).getByRole('row').nth(1)).toHaveAttribute('data-testid', 'admin-admin')
    await expect(table(page).getByRole('columnheader')).toHaveText([
      'Name',
      'Access',
      'Sections',
      '2FA status',
      'Actions',
    ])

    await expect(page.getByTestId('admin-access-admin')).toContainText('NethVoice administrator')
    await expect(page.getByTestId('admin-me-admin')).toHaveText('(me)')
    await expect(page.getByTestId('admin-sections-admin')).toHaveText('All sections')
    await expect(page.getByTestId('admin-two-factor-admin')).toContainText('Configured')
    await expect(page.getByTestId('admin-two-factor-admin')).toContainText('Mandatory')
    const configured = await page
      .getByTestId('admin-two-factor-admin')
      .getByText('Configured')
      .boundingBox()
    const mandatory = await page.getByTestId('admin-two-factor-required-admin').boundingBox()
    expect(mandatory!.x).toBeGreaterThan(configured!.x + configured!.width)
    expect(
      Math.abs(mandatory!.y + mandatory!.height / 2 - (configured!.y + configured!.height / 2)),
    ).toBeLessThan(4)
    await expect(row(page, 'a.miller')).toContainText('Anna Miller')
    await expect(page.getByTestId('admin-me-a.miller')).toHaveCount(0)
    await expect(page.getByTestId('admin-access-a.miller')).toContainText('Limited access')
    await expect(page.getByTestId('admin-sections-a.miller')).toHaveText(
      'Users and groups, Physical phones',
    )
    await expect(page.getByTestId('admin-two-factor-a.miller')).toHaveText('Configured')
    await expect(page.getByTestId('admin-access-b.smith')).toContainText('Read-only access')
    await expect(page.getByTestId('admin-sections-b.smith')).toHaveText(
      'All sections except Access control',
    )
    await expect(page.getByTestId('admin-disabled-b.smith')).toHaveText('Disabled')
    await expect(page.getByTestId('admin-two-factor-b.smith')).toHaveText('Not configured')
    const missing = row(page, 'g.white').getByRole('button', {
      name: 'Not in the account provider',
    })
    await expect(missing).toHaveAttribute('data-testid', 'admin-missing-g.white')
    await expect(row(page, 'g.white')).not.toContainText('Not in the account provider')
    await missing.hover()
    await expect(page.getByRole('tooltip')).toHaveText('Not in the account provider')
    await expect(page.getByTestId('admin-access-g.white')).toContainText('Limited access')
    await expect(page.getByTestId('admin-sections-g.white')).toHaveText('Dialplan')
    await expect(page.getByTestId('admin-two-factor-g.white')).toHaveText('Unknown')
    await expect(
      page.getByRole('navigation').getByRole('link', { name: 'Access control' }),
    ).toHaveAttribute('aria-current', 'page')
  })

  test('explains why the administrator is not editable', async ({ page }) => {
    await page.goto('./admin-control')

    const reason =
      'The NethVoice administrator is chosen in the NethVoice settings of the cluster administration, and always has access to everything.'
    await expect(row(page, 'admin').getByRole('button', { name: /^Edit/ })).toHaveCount(0)
    const locked = page.getByTestId('admin-read-only-admin')
    await expect(locked).toContainText('Not editable')
    await expect(locked).toContainText(reason)
    await locked.hover()
    await expect(page.locator('[data-tippy-root]').getByText(reason)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Actions for admin' })).toHaveCount(0)
  })

  test('grants access to an existing user of the account provider', async ({ page, mockApi }) => {
    const drawer = await openGrant(page)
    await expect(drawer.getByRole('radio', { name: /^Existing user/ })).toBeChecked()

    await pickUser(page, 'dav', /Christopher Davis/)
    await expect(drawer.getByRole('radio', { name: /^Administrator/ })).toBeChecked()
    await expect(drawer.getByTestId('admin-two-factor-required')).toContainText('Enabled')
    await drawer.getByText('Read-only access', { exact: true }).click()
    await drawer.getByRole('checkbox', { name: 'Dialplan' }).check()
    await drawer.getByRole('button', { name: 'Grant' }).click()

    await expect(drawer).toBeHidden()
    expect(mockApi.callsTo('GET', `${REST_V2}/admins/candidates`).length).toBeGreaterThan(0)
    expect(mockApi.callsTo('POST', `${REST_V2}/admins`).at(-1)?.body).toEqual({
      username: 'c.davis',
      permissions: ['routes'],
      read_only: true,
      two_factor_required: true,
    })
    await expect(toasts(page).getByText('Access granted')).toBeVisible()
    await expect(page.getByTestId('admin-access-c.davis')).toContainText('Read-only access')
    await expect(page.getByTestId('admin-sections-c.davis')).toHaveText('Dialplan')
    await expect(page.getByTestId('admin-two-factor-c.davis')).toHaveText('Not configured')
  })

  test('shows a change at once while the list reloads slowly', async ({ page, mockApi }) => {
    const drawer = await openGrant(page)
    await expect(row(page, 'a.miller')).toBeVisible()
    // From now on the list waits for the account provider until the spec releases it.
    let release = () => {}
    const listed = mockApi.callsTo('GET', `${REST_V2}/admins`).length
    mockApi.on('GET', `${REST_V2}/admins`, async () => {
      await new Promise<void>((resolve) => (release = resolve))
      return v2({
        access_control: {
          admins: [...ADMINS, granted('c.davis', 'Christopher Davis', ['routes'])],
          manageable: true,
          reason: null,
          store_available: true,
        },
      })
    })

    await pickUser(page, 'dav', /Christopher Davis/)
    await drawer.getByText('Limited access', { exact: true }).click()
    await drawer.getByRole('checkbox', { name: 'Dialplan' }).check()
    await drawer.getByRole('button', { name: 'Grant' }).click()

    await expect(drawer).toBeHidden()
    await expect(row(page, 'c.davis')).toContainText('Dialplan')
    await expect(page.getByTestId('updating-table')).toBeVisible()
    await expect(table(page).getByRole('row')).toHaveCount(ADMINS.length + 2)
    await expect.poll(() => mockApi.callsTo('GET', `${REST_V2}/admins`).length).toBe(listed + 1)

    release()
    await expect(page.getByTestId('updating-table')).toBeHidden()
    await expect(row(page, 'c.davis')).toBeVisible()

    await page.getByRole('button', { name: 'Actions for g.white' }).click()
    await page.getByRole('menuitem', { name: 'Revoke access' }).click()
    await page
      .getByRole('dialog', { name: 'Revoke access' })
      .getByRole('button', { name: 'Revoke' })
      .click()
    await expect(row(page, 'g.white')).toHaveCount(0)
    await expect(page.getByTestId('updating-table')).toBeVisible()
    release()
    await expect(page.getByTestId('updating-table')).toBeHidden()
  })

  test('asks to choose a user and a section', async ({ page, mockApi }) => {
    const drawer = await openGrant(page)
    await expect(drawer.getByRole('radio', { name: /^Administrator/ })).toBeChecked()
    await drawer.getByText('Limited access', { exact: true }).click()

    await drawer.getByRole('button', { name: 'Grant' }).click()

    await expect(drawer.getByText('Select a user')).toBeVisible()
    await expect(drawer.getByText('Select at least one section')).toBeVisible()
    expect(mockApi.callsTo('POST', `${REST_V2}/admins`)).toHaveLength(0)
  })

  test('says when no user matches the search', async ({ page }) => {
    await openGrant(page)
    const combobox = page.getByRole('combobox', { name: 'User' })
    await combobox.click()
    await combobox.fill('nobody')

    await expect(page.getByText('No users found')).toBeVisible()
  })

  test('says when the account provider cannot be reached while searching', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('GET', `${REST_V2}/admins/candidates`, v2Error(503, 'domain_unavailable'))
    const drawer = await openGrant(page)

    await expect(drawer.getByTestId('admin-candidates-error')).toContainText(
      "The account provider can't be reached. Try again later.",
    )
  })

  test('creates a user with full access', async ({ page, mockApi }) => {
    const drawer = await openGrant(page)
    await drawer.getByText('New user', { exact: true }).click()
    await fillNewUser(drawer)
    await drawer.getByText('Administrator', { exact: true }).click()
    await drawer.getByRole('button', { name: 'Grant' }).click()

    await expect(drawer).toBeHidden()
    expect(mockApi.callsTo('POST', `${REST_V2}/admins`).at(-1)?.body).toEqual({
      username: 'z.hart',
      permissions: ['full_access'],
      read_only: false,
      two_factor_required: true,
      account: { display_name: 'Zoe Hart', password: NEW_PASSWORD },
    })
  })

  test('shows the refusals of the account provider on their fields', async ({ page, mockApi }) => {
    mockApi.on(
      'POST',
      `${REST_V2}/admins`,
      v2Invalid([{ key: 'account.password', message: 'password_rejected' }]),
    )
    const drawer = await openGrant(page)
    await drawer.getByText('New user', { exact: true }).click()
    await fillNewUser(drawer)
    await drawer.getByText('Administrator', { exact: true }).click()
    await drawer.getByRole('button', { name: 'Grant' }).click()

    await expect(
      drawer.getByText('The account provider does not accept this password'),
    ).toBeVisible()
    await expect(drawer.getByLabel('Password', { exact: true })).toBeFocused()

    mockApi.on(
      'POST',
      `${REST_V2}/admins`,
      v2Invalid([{ key: 'username', message: 'already_exists' }]),
    )
    await drawer.getByRole('button', { name: 'Grant' }).click()
    await expect(drawer.getByText('This username already exists')).toBeVisible()

    mockApi.on(
      'POST',
      `${REST_V2}/admins`,
      v2Invalid([{ key: 'username', message: 'invalid_format' }]),
    )
    await drawer.getByRole('button', { name: 'Grant' }).click()
    await expect(
      drawer.getByText(
        'Use lowercase letters, numbers, dot, dash and underscore, starting with a letter',
      ),
    ).toBeVisible()

    mockApi.on('POST', `${REST_V2}/admins`, v2Error(403, 'protected_account'))
    await drawer.getByRole('button', { name: 'Grant' }).click()
    await expect(drawer.getByText('This username is reserved')).toBeVisible()
  })

  test('changes the access and requires two-factor authentication', async ({ page, mockApi }) => {
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Edit a.miller' }).click()
    const drawer = page.getByRole('dialog', { name: 'Edit access' })

    await expect(drawer.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(
      'Anna Miller',
    )
    await expect(drawer.getByRole('textbox', { name: 'Username' })).toHaveValue('a.miller')
    await expect(drawer.getByRole('radio', { name: /^Limited access/ })).toBeChecked()
    await drawer.getByText('Administrator', { exact: true }).click()
    await drawer.getByTestId('admin-two-factor-required').getByText('Disabled').click()
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(drawer).toBeHidden()
    expect(mockApi.callsTo('PUT', `${REST_V2}/admins/a.miller`).at(-1)?.body).toEqual({
      permissions: ['full_access'],
      read_only: false,
      two_factor_required: true,
    })
    await expect(toasts(page).getByText('Access updated')).toBeVisible()
    await expect(page.getByTestId('admin-two-factor-required-a.miller')).toBeVisible()
  })

  test('shows why the server refused a change in the drawer', async ({ page, mockApi }) => {
    mockApi.on('PUT', `${REST_V2}/admins/:username`, v2Error(503, 'store_unavailable'))
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Edit a.miller' }).click()
    const drawer = page.getByRole('dialog', { name: 'Edit access' })
    await drawer.getByText('Read-only access', { exact: true }).click()
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(drawer.getByText('Cannot save access')).toBeVisible()
    await expect(
      drawer.getByText("The access permissions can't be saved now. Try again later."),
    ).toBeVisible()
  })

  test('revokes the access and keeps the user in the account provider', async ({
    page,
    mockApi,
  }) => {
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Actions for g.white' }).click()
    await page.getByRole('menuitem', { name: 'Revoke access' }).click()
    const modal = page.getByRole('dialog', { name: 'Revoke access' })

    await expect(modal).toContainText(
      'g.white will no longer be able to sign in to the administration of NethVoice and will be signed out at once. The user g.white stays in the account provider.',
    )
    await expect(modal).not.toContainText('extension')
    await modal.getByRole('button', { name: 'Revoke' }).click()

    await expect(modal).toBeHidden()
    expect(mockApi.callsTo('DELETE', `${REST_V2}/admins/g.white`)).toHaveLength(1)
    await expect(row(page, 'g.white')).toHaveCount(0)
    await expect(toasts(page).getByText('Access revoked')).toBeVisible()
  })

  test('resets the two-factor authentication of a user', async ({ page, mockApi }) => {
    await page.goto('./admin-control')
    await expect(page.getByRole('button', { name: 'Actions for b.smith' })).toBeVisible()
    await page.getByRole('button', { name: 'Actions for a.miller' }).click()
    await page.getByRole('menuitem', { name: 'Reset 2FA' }).click()
    const modal = page.getByRole('dialog', { name: 'Reset 2FA' })
    await expect(modal).toContainText('The user can enable it again from Account settings.')
    await expect(modal).not.toContainText('must set it up again')
    await expect(modal).not.toContainText('NethLink')
    await modal.getByRole('button', { name: 'Reset' }).click()

    await expect(modal).toBeHidden()
    expect(mockApi.callsTo('DELETE', `${REST_V2}/admins/a.miller/two-factor`)).toHaveLength(1)
    await expect(page.getByTestId('admin-two-factor-a.miller')).toHaveText('Disabled')
  })

  test('says that a mandatory two-factor authentication is set up again after a reset', async ({
    page,
    mockApi,
  }) => {
    mockAdminsApi(mockApi, {
      admins: [
        ADMINISTRATOR,
        granted('b.smith', 'Bob Smith', ['full_access'], {
          two_factor_required: true,
          two_factor_enabled: true,
        }),
      ],
    })
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Actions for b.smith' }).click()
    await page.getByRole('menuitem', { name: 'Reset 2FA' }).click()
    const modal = page.getByRole('dialog', { name: 'Reset 2FA' })

    await expect(modal).toContainText('The user must set it up again at the next sign-in.')
    await expect(modal).not.toContainText('enable it again')
    await expect(modal).not.toContainText('NethLink')
  })

  test('says that a user with an extension keeps it after the revocation', async ({
    page,
    mockApi,
  }) => {
    mockAdminsApi(mockApi, {
      admins: [
        ADMINISTRATOR,
        granted('a.miller', 'Anna Miller', ['users'], { has_extension: true }),
      ],
    })
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Actions for a.miller' }).click()
    await page.getByRole('menuitem', { name: 'Revoke access' }).click()

    await expect(page.getByRole('dialog', { name: 'Revoke access' })).toContainText(
      'The user a.miller stays in the account provider, with their extension and devices.',
    )
  })

  test('shows the administrator access in orange', async ({ page, mockApi }) => {
    mockAdminsApi(mockApi, {
      admins: [ADMINISTRATOR, granted('a.miller', 'Anna Miller', ['full_access'])],
    })
    await page.goto('./admin-control')
    const badge = page.getByTestId('admin-access-a.miller').getByText('Administrator')

    await expect(badge).toHaveClass(/bg-orange-100/)
    await expect(badge).toHaveClass(/text-orange-800/)
  })

  test('closes the drawers without asking to discard the changes', async ({ page, mockApi }) => {
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Edit a.miller' }).click()
    const edit = page.getByRole('dialog', { name: 'Edit access' })
    await edit.getByText('Administrator', { exact: true }).click()
    await edit.getByRole('button', { name: 'Cancel' }).click()

    await expect(edit).toBeHidden()
    await expect(page.getByRole('dialog', { name: 'Unsaved changes' })).toHaveCount(0)

    await page.getByRole('button', { name: 'Grant access' }).click()
    const grant = page.getByRole('dialog', { name: 'Grant access' })
    await grant.getByText('Limited access', { exact: true }).click()
    await grant.getByRole('button', { name: 'Close side drawer' }).click()

    await expect(grant).toBeHidden()
    await expect(page.getByRole('dialog', { name: 'Unsaved changes' })).toHaveCount(0)
    expect(mockApi.callsTo('PUT', `${REST_V2}/admins/a.miller`)).toHaveLength(0)
  })

  test('opens a read-only full access as read-only access to every section', async ({
    page,
    mockApi,
  }) => {
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Edit b.smith' }).click()
    const drawer = page.getByRole('dialog', { name: 'Edit access' })

    await expect(drawer.getByRole('textbox', { name: 'Username' })).toHaveValue('b.smith')
    await expect(drawer.getByRole('radio', { name: /^Read-only access/ })).toBeChecked()
    for (const section of ['Dashboard', 'Trunks', 'Integrations']) {
      await expect(drawer.getByRole('checkbox', { name: section })).toBeChecked()
    }
    await expect(drawer.getByTestId('admin-two-factor-required')).toContainText('Enabled')
    await drawer.getByTestId('admin-two-factor-info').hover()
    await expect(
      page
        .locator('[data-tippy-root]')
        .getByText("The user must set it up at the next sign-in and can't turn it off."),
    ).toBeVisible()
    await drawer.getByRole('button', { name: 'Cancel' }).click()
    await expect(drawer.getByRole('button', { name: 'Cancel' })).toBeHidden()
    expect(mockApi.callsTo('PUT', `${REST_V2}/admins/b.smith`)).toHaveLength(0)
  })

  test('filters and sorts the users with access', async ({ page }) => {
    await page.goto('./admin-control')
    await expect(row(page, 'a.miller')).toBeVisible()

    await page.getByRole('textbox', { name: 'Filter users' }).fill('smi')
    await expect(table(page).getByRole('row')).toHaveCount(2)
    await expect(row(page, 'b.smith')).toBeVisible()

    await page.getByRole('textbox', { name: 'Filter users' }).fill('')
    await page.getByRole('button', { name: 'Open filter Access' }).click()
    await page.getByRole('checkbox', { name: 'Limited access', exact: true }).check()
    await page.keyboard.press('Escape')
    await expect(table(page).getByRole('row')).toHaveCount(3)
    await expect(row(page, 'a.miller')).toBeVisible()
    await expect(row(page, 'g.white')).toBeVisible()

    await page.getByRole('textbox', { name: 'Filter users' }).fill('nobody')
    const empty = page.getByTestId('admin-control-no-match')
    await expect(empty).toContainText('No users found')
    await expect(empty).toContainText('Try changing your search filters.')
    await empty.getByRole('button', { name: 'Reset filters' }).click()
    await expect(table(page).getByRole('row')).toHaveCount(ADMINS.length + 1)

    await table(page).getByRole('button', { name: 'Access', exact: true }).click()
    await expect(table(page).getByRole('row').nth(1)).toHaveAttribute('data-testid', 'admin-admin')
    await expect(table(page).getByRole('row').nth(2)).toHaveAttribute(
      'data-testid',
      'admin-a.miller',
    )
    await expect(table(page).getByRole('row').nth(4)).toHaveAttribute(
      'data-testid',
      'admin-b.smith',
    )
  })

  test('opens the drawer and the modal with the keyboard and returns the focus', async ({
    page,
  }) => {
    await page.goto('./admin-control')
    const edit = page.getByRole('button', { name: 'Edit a.miller' })
    await edit.focus()
    await page.keyboard.press('Enter')

    const drawer = page.getByRole('dialog', { name: 'Edit access' })
    await expect(drawer.getByRole('radio', { name: /^Administrator/ })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(drawer.getByRole('radio', { name: /^Administrator/ })).toBeHidden()
    await expect(edit).toBeFocused()

    const menuButton = page.getByRole('button', { name: 'Actions for a.miller' })
    await menuButton.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menuitem', { name: 'Revoke access' })).toBeVisible()
    await page.getByRole('menuitem', { name: 'Revoke access' }).focus()
    await page.keyboard.press('Enter')
    const modal = page.getByRole('dialog', { name: 'Revoke access' })
    await expect(modal.getByRole('button', { name: 'Cancel' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(modal.getByRole('button', { name: 'Cancel' })).toBeHidden()
    await expect(menuButton).toBeFocused()
  })

  test('fits a phone screen', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('./admin-control')
    await expect(row(page, 'a.miller')).toBeVisible()
    const overflow = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
    expect(await overflow()).toBeLessThanOrEqual(0)

    await page.getByRole('button', { name: 'Edit a.miller' }).click()
    const drawer = page.getByRole('dialog', { name: 'Edit access' })
    await drawer.getByRole('button', { name: 'Save' }).scrollIntoViewIfNeeded()
    await expect(drawer.getByRole('button', { name: 'Save' })).toBeInViewport()
    expect(await overflow()).toBeLessThanOrEqual(0)
  })
})

test.describe('admin control with a limited account provider', () => {
  test.beforeEach(({ signedIn }) => {
    void signedIn
  })

  test('offers only existing users with an external account provider', async ({
    page,
    mockApi,
  }) => {
    mockAdminsApi(mockApi, { manageable: false, reason: 'external' })
    const drawer = await openGrant(page)

    await expect(drawer.getByTestId('admin-user-mode')).toHaveCount(0)
    await expect(drawer.getByTestId('admin-new-user-unavailable')).toContainText(
      "New users can't be created from here. Choose an existing user, or create the user in the account provider first.",
    )
    await expect(drawer.getByRole('combobox', { name: 'User' })).toBeVisible()
  })

  test('explains that the account provider cannot be reached', async ({ page, mockApi }) => {
    mockAdminsApi(mockApi, { manageable: false, reason: 'unavailable' })
    const drawer = await openGrant(page)

    await expect(drawer.getByTestId('admin-new-user-unavailable')).toContainText(
      "The account provider can't be reached now: new users can't be created.",
    )
  })

  test('says when the access permissions cannot be read', async ({ page, mockApi }) => {
    mockAdminsApi(mockApi, { storeAvailable: false, admins: [ADMINISTRATOR] })
    await page.goto('./admin-control')

    await expect(page.getByTestId('admin-control-store-unavailable')).toContainText(
      'Cannot read access permissions',
    )
    await expect(page.getByRole('button', { name: 'Grant access' })).toBeDisabled()
  })

  test('reports a load error and retries', async ({ page, mockApi }) => {
    let fail = true
    mockAdminsApi(mockApi)
    mockApi.on('GET', `${REST_V2}/admins`, () =>
      fail
        ? v2Error(500, 'internal_error', [], 'invented failure')
        : v2({
            access_control: {
              admins: ADMINS,
              manageable: true,
              reason: null,
              store_available: true,
            },
          }),
    )
    await page.goto('./admin-control')

    await expect(page.getByText('Cannot retrieve users with access')).toBeVisible()
    fail = false
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(row(page, 'a.miller')).toBeVisible()
  })
})

test.describe('admin control for a limited administrator', () => {
  test.beforeEach(async ({ page, mockApi }) => {
    await page.addInitScript(() => {
      localStorage.setItem('secretkey', JSON.stringify({ user: 'operator', hash: 'e2e-secret' }))
    })
    mockPermissions(mockApi, ['integrations'], 'operator')
    mockApi.allowUnmockedCalls()
  })

  test('cannot see the section nor open it', async ({ page, mockApi }) => {
    await page.goto('./integrations')
    await expect(page.getByRole('heading', { name: 'Integrations', level: 1 })).toBeVisible()
    await expect(
      page.getByRole('navigation').getByRole('link', { name: 'Access control' }),
    ).toHaveCount(0)

    await page.goto('./admin-control')
    await expect(page).toHaveURL(/\/pbx\/admin-control$/)
    await expect(page.getByRole('heading', { name: 'Access control', level: 1 })).toBeVisible()
    await expect(page.getByText('Restricted page')).toBeVisible()
    await page.getByRole('button', { name: 'Go to Integrations' }).click()
    await expect(page).toHaveURL(/\/pbx\/integrations(\/[a-z-]+)?$/)
    expect(mockApi.callsTo('GET', `${REST_V2}/admins`)).toHaveLength(0)
  })
})

test.describe('admin control on a laptop screen', () => {
  test.use({ locale: 'it-IT', viewport: { width: 1440, height: 900 } })

  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockAdminsApi(mockApi, {
      admins: [
        ADMINISTRATOR,
        granted('andrea', 'Andrea', ['full_access']),
        granted('qa_manual_user', 'qa_manual_user', ['full_access'], { read_only: true }),
      ],
    })
  })

  test('never breaks a word of the names', async ({ page }) => {
    await page.goto('./admin-control')
    await expect(row(page, 'qa_manual_user')).toBeVisible()

    const brokenWords = await row(page, 'qa_manual_user')
      .locator('xpath=ancestor::table')
      .evaluate((grid) => {
        const broken: string[] = []
        for (const cell of Array.from(grid.querySelectorAll('tbody tr td:first-child'))) {
          const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const text = node.textContent ?? ''
            for (const match of text.matchAll(/\S+/g)) {
              const range = document.createRange()
              range.setStart(node, match.index)
              range.setEnd(node, match.index + match[0].length)
              const tops = new Set(Array.from(range.getClientRects()).map((rect) => rect.top))
              if (tops.size > 1) {
                broken.push(match[0])
              }
            }
          }
        }
        return broken
      })
    expect(brokenWords).toEqual([])
  })
})
