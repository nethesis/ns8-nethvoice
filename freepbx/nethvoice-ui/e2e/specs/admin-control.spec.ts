//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import {
  expect,
  mockPermissions,
  REST_V2,
  test,
  type MockApi,
  v2,
  v2Error,
} from '../fixtures/mockApi'

const GROUPS = {
  full_access: 'nethvoice3-admins',
  dashboard: 'nethvoice3-dashboard',
  users: 'nethvoice3-users',
  trunks: 'nethvoice3-trunks',
  routes: 'nethvoice3-routes',
  phones: 'nethvoice3-phones',
  agents: 'nethvoice3-voiceagents',
  integrations: 'nethvoice3-integrations',
}

type Admin = {
  username: string
  display_name: string | null
  source: 'domain' | 'domain_admin'
  permissions: string[]
  read_only?: boolean
  groups: string[]
  locked: boolean | null
  editable: boolean
  removable: boolean
  reason: string | null
}

const domainAdmin = (
  username: string,
  display_name: string,
  permissions: string[],
  overrides: Partial<Admin> = {},
): Admin => ({
  username,
  display_name,
  source: 'domain',
  permissions,
  groups: permissions.map(
    (permission) => GROUPS[permission as keyof typeof GROUPS] ?? `nethvoice3-${permission}`,
  ),
  locked: false,
  editable: true,
  removable: true,
  reason: null,
  ...overrides,
})

type LocalAdmin = { username: string; permissions: string[] }

type DomainGroup = {
  permission: string
  group: string
  exists: boolean | null
  members: string[] | null
}

const ADMINS: Admin[] = [
  domainAdmin('a.miller', 'Anna Miller', ['users', 'phones']),
  domainAdmin('b.smith', 'Bob Smith', ['full_access'], { locked: true }),
  domainAdmin('d.jones', 'Daniel Jones', ['superadmin'], {
    source: 'domain_admin',
    groups: [],
    editable: false,
    removable: false,
    reason: 'domain_admin',
  }),
]

const LOCAL_ADMINS: LocalAdmin[] = [
  { username: 'operator', permissions: ['dashboard'] },
  { username: 'qa_boss', permissions: ['full_access'] },
]

const DOMAIN_GROUPS: DomainGroup[] = [
  { permission: 'superadmin', group: 'Domain Admins', exists: true, members: ['d.jones'] },
  { permission: 'full_access', group: GROUPS.full_access, exists: true, members: ['b.smith'] },
  { permission: 'dashboard', group: GROUPS.dashboard, exists: false, members: [] },
  { permission: 'users', group: GROUPS.users, exists: true, members: ['a.miller'] },
  { permission: 'trunks', group: GROUPS.trunks, exists: true, members: [] },
  { permission: 'routes', group: GROUPS.routes, exists: false, members: [] },
  { permission: 'phones', group: GROUPS.phones, exists: true, members: ['a.miller'] },
  { permission: 'agents', group: GROUPS.agents, exists: false, members: [] },
  { permission: 'integrations', group: GROUPS.integrations, exists: false, members: [] },
]

const ACCOUNTS = [
  { username: 'a.miller', display_name: 'Anna Miller', admin_access: 'sections' },
  { username: 'b.smith', display_name: 'Bob Smith', admin_access: 'full_access', locked: true },
  { username: 'c.davis', display_name: 'Christopher Davis', admin_access: null },
  { username: 'd.jones', display_name: 'Daniel Jones', domain_admin: true },
  { username: 'e.brown', display_name: 'Emma Brown', admin_access: 'superadmin' },
  { username: 'operator', display_name: 'Olivia Reed', admin_access: null },
  { username: 'f.green', display_name: 'Frank Green', admin_access: 'other_instance' },
  { username: 'support-desk', display_name: 'Support desk', admin_access: null },
].map((account) => ({
  mail: '',
  locked: false,
  domain_admin: false,
  ...account,
}))

type ControlOptions = {
  manageable?: boolean
  reason?: string | null
  admins?: Admin[]
  localAdmins?: LocalAdmin[]
  domainGroups?: DomainGroup[]
  prefix?: string
  groups?: Record<string, string>
}

const mockAdminsApi = (mockApi: MockApi, options: ControlOptions = {}) => {
  let admins = (options.admins ?? ADMINS).map((admin) => ({ ...admin }))
  let localAdmins = (options.localAdmins ?? LOCAL_ADMINS).map((admin) => ({ ...admin }))

  mockApi
    .on('GET', `${REST_V2}/user-domain`, v2({ manageable: true, reason: null }))
    .on('GET', `${REST_V2}/user-domain/accounts`, v2({ accounts: ACCOUNTS }))
    .on('GET', `${REST_V2}/admins`, () =>
      v2({
        access_control: {
          prefix: options.prefix ?? 'nethvoice3',
          groups: options.groups ?? GROUPS,
          manageable: options.manageable ?? true,
          reason: options.reason ?? null,
          admins,
          domain_groups: options.domainGroups ?? DOMAIN_GROUPS,
          local_admins: localAdmins,
        },
      }),
    )
    .on('POST', `${REST_V2}/admins/:username/convert`, (request) => {
      const local = decodeURIComponent(request.path.split('/').at(-2) ?? '')
      const { username, display_name, permissions } = request.body as {
        username: string
        display_name?: string
        permissions: string[]
      }
      const account = ACCOUNTS.find((candidate) => candidate.username === username)
      const converted = domainAdmin(
        username,
        display_name ?? account?.display_name ?? '',
        permissions,
      )
      localAdmins = localAdmins.filter((admin) => admin.username !== local)
      admins = [...admins.filter((admin) => admin.username !== username), converted]
      return v2({ admin: converted }, display_name === undefined ? 200 : 201)
    })
    .on('PUT', `${REST_V2}/admins/:username`, (request) => {
      const username = decodeURIComponent(request.path.split('/').at(-1) ?? '')
      const { permissions, read_only } = request.body as {
        permissions: string[]
        read_only?: boolean
      }
      const account = ACCOUNTS.find((candidate) => candidate.username === username)
      const updated = domainAdmin(username, account?.display_name ?? '', permissions, {
        read_only: read_only === true,
      })

      admins = admins.some((admin) => admin.username === username)
        ? admins.map((admin) => (admin.username === username ? updated : admin))
        : [...admins, updated]
      return v2({ admin: updated })
    })
    .on('POST', `${REST_V2}/admins`, (request) => {
      const { username, display_name, permissions, read_only } = request.body as {
        username: string
        display_name: string
        permissions: string[]
        read_only?: boolean
      }
      const created = domainAdmin(username, display_name, permissions, {
        read_only: read_only === true,
      })
      admins = [...admins, created]
      return v2({ admin: created }, 201)
    })
    .on('DELETE', `${REST_V2}/admins/:username`, (request) => {
      const username = decodeURIComponent(request.path.split('/').at(-1) ?? '')
      admins = admins.filter((admin) => admin.username !== username)
      localAdmins = localAdmins.filter((admin) => admin.username !== username)
      return v2()
    })
  return mockApi
}

const table = (page: Page) => page.getByRole('grid', { name: 'Users with access', exact: true })

const row = (page: Page, username: string) => page.getByTestId(`admin-${username}`)

const localRow = (page: Page, username: string) => page.getByTestId(`local-admin-${username}`)

const groupRow = (page: Page, permission: string) => page.getByTestId(`admin-group-${permission}`)

const toasts = (page: Page) => page.getByTestId('toast-notifications')

const NEW_PASSWORD = 'Invented-Secret-42!'

const openNewUser = async (page: Page) => {
  await page.goto('./admin-control')
  await page.getByRole('button', { name: 'Grant access' }).click()
  const drawer = page.getByRole('dialog', { name: 'Grant access' })
  await drawer.getByText('New user', { exact: true }).click()
  await expect(drawer.getByRole('radio', { name: /^New user/ })).toBeChecked()
  return drawer
}

const fillNewUser = async (
  drawer: ReturnType<Page['getByRole']>,
  values: Partial<
    Record<'username' | 'name' | 'surname' | 'email' | 'password' | 'confirm', string>
  > = {},
) => {
  await drawer.getByRole('textbox', { name: 'Username' }).fill(values.username ?? 'z.hart')
  await drawer.getByRole('textbox', { name: 'First name', exact: true }).fill(values.name ?? 'Zoe')
  await drawer.getByRole('textbox', { name: 'Last name' }).fill(values.surname ?? 'Hart')
  await drawer.getByRole('textbox', { name: /^Email/ }).fill(values.email ?? '')
  await drawer.getByLabel('Password', { exact: true }).fill(values.password ?? NEW_PASSWORD)
  await drawer.getByLabel('Confirm password').fill(values.confirm ?? NEW_PASSWORD)
}

const pickUser = async (page: Page, username: string) => {
  const combobox = page.getByRole('combobox', { name: 'User' })
  await combobox.click()
  await combobox.fill(username)
  await page.getByRole('option', { name: new RegExp(username) }).click()
}

test.describe('admin control', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockAdminsApi(mockApi)
  })

  test('lists the administrators with their access and the domain groups', async ({ page }) => {
    await page.goto('./admin-control')

    await expect(page.getByRole('heading', { name: 'Access control', level: 1 })).toBeVisible()
    await expect(table(page).getByRole('row')).toHaveCount(ADMINS.length + 1)

    await expect(row(page, 'a.miller')).toContainText('Anna Miller')
    await expect(row(page, 'a.miller')).toContainText('Users and groups')
    await expect(row(page, 'a.miller')).toContainText('Physical phones')
    await expect(row(page, 'a.miller')).toContainText('Domain group')
    await expect(row(page, 'b.smith')).toContainText('Administrator')
    await expect(row(page, 'b.smith')).not.toContainText('Superadmin')
    await expect(page.getByTestId('admin-disabled-b.smith')).toHaveText('Disabled')
    await expect(row(page, 'd.jones')).toContainText('Domain administrator')
    await expect(row(page, 'd.jones')).toContainText('Superadmin')
    await expect(row(page, 'operator')).toHaveCount(0)
    await expect(row(page, 'admin')).toHaveCount(0)

    const groups = page.getByTestId('admin-control-groups')
    await expect(groups).toContainText('Domain groups')
    for (const group of [...Object.values(GROUPS), 'Domain Admins']) {
      await expect(groups.getByRole('button', { name: group, exact: true })).toBeVisible()
    }
    await expect(groupRow(page, 'superadmin')).toContainText('Superadmin')
    await expect(groupRow(page, 'superadmin')).toContainText('1 member: d.jones')
    await expect(groupRow(page, 'full_access')).toContainText('Administrator')
    await expect(groupRow(page, 'full_access')).toContainText('1 member: b.smith')
    await expect(groupRow(page, 'trunks')).toContainText('No members')
    await expect(groupRow(page, 'routes')).toContainText(
      'Created the first time you grant this access',
    )
    await expect(
      page.getByRole('navigation').getByRole('link', { name: 'Access control' }),
    ).toHaveAttribute('aria-current', 'page')
  })

  test('shows why a domain administrator is read only', async ({ page }) => {
    await page.goto('./admin-control')

    const reason =
      'Domain administrators are superadmins, with access to everything. You can change them from the Domains and users page of NethServer 8.'
    await expect(row(page, 'd.jones').getByRole('button', { name: /^Edit/ })).toHaveCount(0)
    const readOnly = page.getByTestId('admin-read-only-d.jones')
    await expect(readOnly).toContainText('Not editable')
    await expect(readOnly).toContainText(reason)
    await readOnly.hover()
    await expect(page.locator('[data-tippy-root]').getByText(reason)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Actions for d.jones' })).toHaveCount(0)
  })

  test('lists apart the local administrators, which can no longer sign in', async ({ page }) => {
    await page.goto('./admin-control')

    const locals = page.getByTestId('local-admins')
    await expect(locals).toContainText('Local accounts can no longer sign in')
    await expect(locals).toContainText(
      'Only users of the account provider can now access the administration. Convert each local account to a domain user with the same access, or delete it.',
    )
    await expect(locals.getByRole('grid', { name: 'Local accounts' })).toBeVisible()
    await expect(localRow(page, 'operator')).toContainText('Dashboard')
    await expect(localRow(page, 'qa_boss')).toContainText('Administrator')
    await expect(
      localRow(page, 'operator').getByRole('button', { name: 'Convert to a domain user operator' }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Actions for local account operator' }),
    ).toBeVisible()
  })

  test('converts a local administrator to the domain user with the same name', async ({
    page,
    mockApi,
  }) => {
    await page.goto('./admin-control')
    await localRow(page, 'operator')
      .getByRole('button', { name: 'Convert to a domain user operator' })
      .click()

    const drawer = page.getByRole('dialog', { name: 'Convert to a domain user' })
    await expect(drawer).toContainText(
      'The local account operator is replaced by a user of the account provider with the access chosen below, then deleted.',
    )
    await expect(drawer.getByRole('radio', { name: /^Existing user/ })).toBeChecked()
    await expect(drawer.getByRole('checkbox', { name: /^Dashboard/ })).toBeChecked()
    await drawer.getByRole('button', { name: 'Convert', exact: true }).click()

    await expect(toasts(page).getByText('Local account converted')).toBeVisible()
    await expect(
      toasts(page).getByText('Local account operator has been replaced by operator.'),
    ).toBeVisible()
    expect(mockApi.callsTo('POST', `${REST_V2}/admins/operator/convert`)[0].body).toEqual({
      username: 'operator',
      permissions: ['dashboard'],
    })
    await expect(localRow(page, 'operator')).toHaveCount(0)
    await expect(row(page, 'operator')).toContainText('Dashboard')
  })

  test('converts a local administrator to a new domain user with full access', async ({
    page,
    mockApi,
  }) => {
    await page.goto('./admin-control')
    await localRow(page, 'qa_boss')
      .getByRole('button', { name: 'Convert to a domain user qa_boss' })
      .click()

    const drawer = page.getByRole('dialog', { name: 'Convert to a domain user' })
    await expect(drawer.getByRole('radio', { name: /^Administrator/ })).toBeChecked()
    await drawer.getByText('New user', { exact: true }).click()
    await expect(drawer.getByRole('textbox', { name: 'Username' })).toHaveValue('qa_boss')
    await drawer.getByRole('textbox', { name: 'First name', exact: true }).fill('Quinn')
    await drawer.getByRole('textbox', { name: 'Last name' }).fill('Boss')
    await drawer.getByLabel('Password', { exact: true }).fill(NEW_PASSWORD)
    await drawer.getByLabel('Confirm password').fill(NEW_PASSWORD)
    await drawer.getByRole('button', { name: 'Convert', exact: true }).click()

    await expect(toasts(page).getByText('Local account converted')).toBeVisible()
    expect(mockApi.callsTo('POST', `${REST_V2}/admins/qa_boss/convert`)[0].body).toEqual({
      username: 'qa_boss',
      display_name: 'Quinn Boss',
      password: NEW_PASSWORD,
      permissions: ['full_access'],
    })
    await expect(localRow(page, 'qa_boss')).toHaveCount(0)
    await expect(row(page, 'qa_boss')).toContainText('Administrator')
  })

  test('shows a refused conversion in the drawer and keeps the local administrator', async ({
    page,
    mockApi,
  }) => {
    mockApi.on(
      'POST',
      `${REST_V2}/admins/:username/convert`,
      v2Error(403, 'domain_admin', [], 'invented server detail'),
    )
    await page.goto('./admin-control')
    await localRow(page, 'operator')
      .getByRole('button', { name: 'Convert to a domain user operator' })
      .click()
    const drawer = page.getByRole('dialog', { name: 'Convert to a domain user' })
    await drawer.getByRole('button', { name: 'Convert', exact: true }).click()

    await expect(drawer.getByText('Cannot convert local account')).toBeVisible()
    await expect(drawer.getByText('invented server detail')).toHaveCount(0)
    await expect(localRow(page, 'operator')).toBeVisible()
  })

  test('adds an administrator for some sections', async ({ page, mockApi }) => {
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Grant access' }).click()

    const drawer = page.getByRole('dialog', { name: 'Grant access' })
    await expect(drawer.getByRole('combobox', { name: 'User' })).toBeFocused()
    await drawer.getByRole('button', { name: 'Grant', exact: true }).click()
    await expect(drawer.getByText('Choose a user', { exact: true }).last()).toBeVisible()
    await expect(drawer.getByText('Choose at least one section')).toBeVisible()
    await expect(drawer.getByRole('combobox', { name: 'User' })).toBeFocused()

    await pickUser(page, 'c.davis')
    await drawer.getByRole('button', { name: 'Grant', exact: true }).click()
    await expect(drawer.getByText('Choose at least one section')).toBeVisible()
    expect(mockApi.callsTo('PUT', `${REST_V2}/admins/:username`)).toHaveLength(0)

    await drawer.getByRole('checkbox', { name: /^Trunks/ }).check()
    await drawer.getByRole('checkbox', { name: /^Dialplan/ }).check()
    await drawer.getByRole('button', { name: 'Grant', exact: true }).click()

    await expect(toasts(page).getByText('Access granted')).toBeVisible()
    await expect(toasts(page).getByText('c.davis can now access the administration.')).toBeVisible()
    expect(mockApi.callsTo('PUT', `${REST_V2}/admins/c.davis`)[0].body).toEqual({
      permissions: ['trunks', 'routes'],
    })
    await expect(row(page, 'c.davis')).toContainText('Trunks')
    await expect(row(page, 'c.davis')).toContainText('Dialplan')
  })

  test('grants the voice agents like the other sections', async ({ page, mockApi }) => {
    await page.goto('./admin-control')
    await expect(groupRow(page, 'agents')).toContainText('Voice agents')
    await expect(groupRow(page, 'agents')).toContainText('nethvoice3-voiceagents')
    await page.getByRole('button', { name: 'Grant access' }).click()

    const drawer = page.getByRole('dialog', { name: 'Grant access' })
    await pickUser(page, 'c.davis')
    const checkboxes = drawer.getByRole('checkbox')
    await expect(checkboxes).toHaveCount(7)
    await expect(checkboxes.nth(5)).toHaveAccessibleName(/^Voice agents/)
    await expect(
      drawer.getByText('Voice agents, their provider trunks and their call activity.'),
    ).toBeVisible()
    await drawer.getByRole('checkbox', { name: /^Voice agents/ }).check()
    await drawer.getByText('Read-only access', { exact: true }).click()
    await drawer.getByRole('button', { name: 'Grant', exact: true }).click()

    await expect(toasts(page).getByText('Access granted')).toBeVisible()
    expect(mockApi.callsTo('PUT', `${REST_V2}/admins/c.davis`)[0].body).toEqual({
      permissions: ['agents'],
      read_only: true,
    })
    await expect(row(page, 'c.davis')).toContainText('Voice agents')
    await expect(page.getByTestId('admin-read-only-badge-c.davis')).toBeVisible()
  })

  test('counts the voice agents in a read-only access to every section', async ({
    page,
    mockApi,
  }) => {
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Grant access' }).click()

    const drawer = page.getByRole('dialog', { name: 'Grant access' })
    await pickUser(page, 'c.davis')
    await drawer.getByText('Read-only access', { exact: true }).click()
    for (const section of [
      'Dashboard',
      'Users and groups',
      'Trunks',
      'Dialplan',
      'Physical phones',
    ]) {
      await drawer.getByRole('checkbox', { name: new RegExp(`^${section}`) }).check()
    }
    await drawer.getByRole('checkbox', { name: /^Integrations/ }).check()
    await drawer.getByRole('button', { name: 'Grant', exact: true }).click()
    await expect(toasts(page).getByText('Access granted')).toBeVisible()
    expect(mockApi.callsTo('PUT', `${REST_V2}/admins/c.davis`)[0].body).toEqual({
      permissions: ['dashboard', 'users', 'trunks', 'routes', 'phones', 'integrations'],
      read_only: true,
    })

    await row(page, 'c.davis').getByRole('button', { name: 'Edit c.davis' }).click()
    const edit = page.getByRole('dialog', { name: 'Edit access' })
    await edit.getByRole('checkbox', { name: /^Voice agents/ }).check()
    await edit.getByRole('button', { name: 'Save' }).click()
    await expect(toasts(page).getByText('Access updated')).toBeVisible()
    expect(mockApi.callsTo('PUT', `${REST_V2}/admins/c.davis`)[1].body).toEqual({
      permissions: ['full_access'],
      read_only: true,
    })
  })

  test('adds an administrator with full access', async ({ page, mockApi }) => {
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Grant access' }).click()

    const drawer = page.getByRole('dialog', { name: 'Grant access' })
    await pickUser(page, 'f.green')
    await drawer.getByText('Administrator', { exact: true }).click()
    await expect(drawer.getByRole('radio', { name: /^Administrator/ })).toBeChecked()
    await expect(drawer.getByRole('checkbox', { name: /^Trunks/ })).toHaveCount(0)
    await drawer.getByRole('button', { name: 'Grant', exact: true }).click()

    await expect(toasts(page).getByText('Access granted')).toBeVisible()
    expect(mockApi.callsTo('PUT', `${REST_V2}/admins/f.green`)[0].body).toEqual({
      permissions: ['full_access'],
    })
    await expect(row(page, 'f.green')).toContainText('Administrator')
  })

  test('creates a user and makes it an administrator', async ({ page, mockApi }) => {
    const drawer = await openNewUser(page)
    await expect(drawer.getByRole('combobox', { name: 'User' })).toHaveCount(0)
    await fillNewUser(drawer, { email: 'zoe@example.org' })
    await drawer.getByRole('checkbox', { name: /^Dashboard/ }).check()
    await drawer.getByRole('checkbox', { name: /^Dialplan/ }).check()
    await drawer.getByRole('button', { name: 'Grant', exact: true }).click()

    await expect(toasts(page).getByText('Access granted')).toBeVisible()
    await expect(toasts(page).getByText('z.hart can now access the administration.')).toBeVisible()
    expect(mockApi.callsTo('POST', `${REST_V2}/admins`)[0].body).toEqual({
      username: 'z.hart',
      display_name: 'Zoe Hart',
      password: NEW_PASSWORD,
      mail: 'zoe@example.org',
      permissions: ['dashboard', 'routes'],
    })
    expect(mockApi.callsTo('PUT', `${REST_V2}/admins/:username`)).toHaveLength(0)
    await expect(row(page, 'z.hart')).toContainText('Zoe Hart')
    await expect(row(page, 'z.hart')).toContainText('Dialplan')
  })

  test('checks the new user before creating it', async ({ page, mockApi }) => {
    const drawer = await openNewUser(page)
    const add = drawer.getByRole('button', { name: 'Grant', exact: true })
    await add.click()

    await expect(drawer.getByText('Enter a username')).toBeVisible()
    await expect(drawer.getByText('Enter a first name')).toBeVisible()
    await expect(drawer.getByText('Enter a last name')).toBeVisible()
    await expect(drawer.getByText('Enter a password')).toBeVisible()
    await expect(drawer.getByText('Confirm the password')).toBeVisible()
    await expect(drawer.getByText('Choose at least one section')).toBeVisible()
    await expect(drawer.getByRole('textbox', { name: 'Username' })).toBeFocused()

    await fillNewUser(drawer, {
      username: 'Bad Name',
      email: 'zoe@',
      password: 'short',
      confirm: 'other',
    })
    await drawer.getByRole('checkbox', { name: /^Trunks/ }).check()
    await add.click()
    await expect(
      drawer.getByText(
        'Use lowercase letters, numbers, dot, dash and underscore, starting with a letter',
      ),
    ).toBeVisible()
    await expect(drawer.getByText('The password does not meet the requirements')).toBeVisible()
    await expect(drawer.getByText('Enter a valid email address')).toBeVisible()
    await expect(drawer.getByRole('textbox', { name: 'Username' })).toBeFocused()

    await fillNewUser(drawer, { username: 'c.davis' })
    await add.click()
    await expect(drawer.getByText('This username already exists')).toBeVisible()
    await fillNewUser(drawer, { username: 'operator' })
    await add.click()
    await expect(drawer.getByText('A local account has this username')).toBeVisible()
    await fillNewUser(drawer, { username: 'support-team' })
    await add.click()
    await expect(drawer.getByText('This username is reserved')).toBeVisible()
    await fillNewUser(drawer, { confirm: 'Other-Secret-42!' })
    await add.click()
    await expect(drawer.getByText('The passwords do not match')).toBeVisible()
    await expect(drawer.getByLabel('Confirm password')).toBeFocused()
    expect(mockApi.callsTo('POST', `${REST_V2}/admins`)).toHaveLength(0)
  })

  test('shows a username taken meanwhile on its field', async ({ page, mockApi }) => {
    mockApi.on(
      'POST',
      `${REST_V2}/admins`,
      v2Error(409, 'username_taken', [], 'invented server detail'),
    )
    const drawer = await openNewUser(page)
    await fillNewUser(drawer)
    await drawer.getByRole('checkbox', { name: /^Integrations/ }).check()
    await drawer.getByRole('button', { name: 'Grant', exact: true }).click()

    await expect(drawer.getByText('This username already exists')).toBeVisible()
    await expect(drawer.getByRole('textbox', { name: 'Username' })).toBeFocused()
    await expect(drawer.getByText('Cannot grant access')).toHaveCount(0)
    await expect(drawer.getByText('invented server detail')).toHaveCount(0)
  })

  test('tells when the account was created but not made an administrator', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('POST', `${REST_V2}/admins`, v2Error(502, 'account_created'))
    const drawer = await openNewUser(page)
    await fillNewUser(drawer)
    await drawer.getByText('Administrator', { exact: true }).click()
    await drawer.getByRole('button', { name: 'Grant', exact: true }).click()

    await expect(drawer.getByText('Cannot grant access')).toBeVisible()
    await expect(
      drawer.getByText(
        "The account was created in the account provider, but access couldn't be granted to it. To try again, choose Existing user and select it.",
      ),
    ).toBeVisible()
    await expect(drawer.getByRole('button', { name: 'Grant', exact: true })).toBeEnabled()
  })

  test('asks before discarding a new user', async ({ page }) => {
    const drawer = await openNewUser(page)
    await drawer.getByRole('textbox', { name: 'Username' }).fill('z.hart')
    await page.keyboard.press('Escape')

    await expect(page.getByRole('heading', { name: 'Unsaved changes' })).toBeVisible()
    await page.getByRole('button', { name: 'Discard changes' }).click()
    await expect(drawer).toBeHidden()
  })

  test('asks before discarding a new user with Cancel', async ({ page }) => {
    const drawer = await openNewUser(page)
    await drawer.getByRole('textbox', { name: 'Username' }).fill('z.hart')
    await drawer.getByRole('button', { name: 'Cancel' }).click()

    await expect(page.getByRole('heading', { name: 'Unsaved changes' })).toBeVisible()
    await page.getByRole('button', { name: 'Keep editing' }).click()
    await expect(drawer.getByRole('textbox', { name: 'Username' })).toHaveValue('z.hart')

    await drawer.getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('button', { name: 'Discard changes' }).click()
    await expect(drawer).toBeHidden()
  })

  test('fits a phone screen while creating a user', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const drawer = await openNewUser(page)
    await drawer.getByRole('button', { name: 'Grant', exact: true }).scrollIntoViewIfNeeded()
    await expect(drawer.getByRole('button', { name: 'Grant', exact: true })).toBeInViewport()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0)
  })

  test('keeps the actions of every administrator on screen at 1024 pixels', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await page.goto('./admin-control')

    await expect(row(page, 'a.miller')).toBeVisible()
    for (const target of [
      row(page, 'a.miller').getByRole('button', { name: /^Edit/ }),
      page.getByTestId('admin-read-only-d.jones'),
    ]) {
      await target.scrollIntoViewIfNeeded()
      await expect(target).toBeInViewport({ ratio: 1 })
    }
    expect(
      await row(page, 'a.miller').evaluate((element) => {
        const clipped: string[] = []
        for (
          let parent: HTMLElement | null = element.closest('table');
          parent && parent !== document.body;
          parent = parent.parentElement
        ) {
          if (parent.scrollWidth > parent.clientWidth + 1) clipped.push(parent.tagName)
        }
        return clipped
      }),
    ).toEqual([])
  })

  test('tells which users cannot be added', async ({ page }) => {
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Grant access' }).click()
    await page.getByRole('combobox', { name: 'User' }).click()

    for (const [username, reason] of [
      ['a.miller', 'Already has access'],
      ['d.jones', 'Already has access'],
      ['e.brown', 'Already a superadmin'],
      ['support-desk', 'Reserved username'],
    ]) {
      const option = page.getByRole('option', { name: new RegExp(`^${username}`) })
      await expect(option).toContainText(reason)
      await expect(option).toHaveAttribute('aria-disabled', 'true')
    }
    await expect(page.getByRole('option', { name: /^c\.davis/ })).toContainText('Christopher Davis')
    await expect(page.getByRole('option', { name: /^c\.davis/ })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await expect(page.getByRole('option', { name: /^admin\b/ })).toHaveCount(0)
  })

  test('changes the sections of an administrator', async ({ page, mockApi }) => {
    await page.goto('./admin-control')
    await row(page, 'a.miller').getByRole('button', { name: 'Edit a.miller' }).click()

    const drawer = page.getByRole('dialog', { name: 'Edit access' })
    await expect(drawer.getByRole('combobox', { name: 'User' })).toBeDisabled()
    await expect(drawer.getByRole('checkbox', { name: /^Users and groups/ })).toBeChecked()
    await expect(drawer.getByRole('checkbox', { name: /^Physical phones/ })).toBeChecked()

    await drawer.getByRole('checkbox', { name: /^Users and groups/ }).uncheck()
    await drawer.getByRole('checkbox', { name: /^Physical phones/ }).uncheck()
    await drawer.getByRole('button', { name: 'Save' }).click()
    await expect(drawer.getByText('Choose at least one section')).toBeVisible()

    await expect(drawer.getByRole('checkbox', { name: /^Settings/ })).toHaveCount(0)
    await drawer.getByRole('checkbox', { name: /^Integrations/ }).check()
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(toasts(page).getByText('Access updated')).toBeVisible()
    expect(mockApi.callsTo('PUT', `${REST_V2}/admins/a.miller`)[0].body).toEqual({
      permissions: ['integrations'],
    })
    await expect(row(page, 'a.miller')).toContainText('Integrations')
    await expect(row(page, 'a.miller')).not.toContainText('Physical phones')
  })

  test('gives full access to an administrator of some sections', async ({ page, mockApi }) => {
    await page.goto('./admin-control')
    await row(page, 'a.miller').getByRole('button', { name: 'Edit a.miller' }).click()

    const drawer = page.getByRole('dialog', { name: 'Edit access' })
    await drawer.getByText('Administrator', { exact: true }).click()
    await expect(drawer.getByRole('radio', { name: /^Administrator/ })).toBeChecked()
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(toasts(page).getByText('Access updated')).toBeVisible()
    expect(mockApi.callsTo('PUT', `${REST_V2}/admins/a.miller`)[0].body).toEqual({
      permissions: ['full_access'],
    })
    await expect(row(page, 'a.miller')).toContainText('Administrator')
  })

  test('adds a read-only administrator of some sections', async ({ page, mockApi }) => {
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Grant access' }).click()

    const drawer = page.getByRole('dialog', { name: 'Grant access' })
    await pickUser(page, 'c.davis')
    await drawer.getByText('Read-only access', { exact: true }).click()
    await expect(drawer.getByRole('radio', { name: /^Read-only access/ })).toBeChecked()
    await drawer.getByRole('button', { name: 'Grant', exact: true }).click()
    await expect(drawer.getByText('Choose at least one section')).toBeVisible()

    await drawer.getByRole('checkbox', { name: /^Users and groups/ }).check()
    await drawer.getByRole('checkbox', { name: /^Physical phones/ }).check()
    await drawer.getByRole('button', { name: 'Grant', exact: true }).click()

    await expect(toasts(page).getByText('Access granted')).toBeVisible()
    expect(mockApi.callsTo('PUT', `${REST_V2}/admins/c.davis`)[0].body).toEqual({
      permissions: ['users', 'phones'],
      read_only: true,
    })
    await expect(page.getByTestId('admin-read-only-badge-c.davis')).toHaveText('Read-only access')
    await expect(row(page, 'c.davis')).toContainText('Users and groups')
    await expect(row(page, 'c.davis')).toContainText('Physical phones')
  })

  test('creates a user with read-only access', async ({ page, mockApi }) => {
    const drawer = await openNewUser(page)
    await fillNewUser(drawer)
    await drawer.getByText('Read-only access', { exact: true }).click()
    await drawer.getByRole('checkbox', { name: /^Trunks/ }).check()
    await drawer.getByRole('button', { name: 'Grant', exact: true }).click()

    await expect(toasts(page).getByText('Access granted')).toBeVisible()
    expect(mockApi.callsTo('POST', `${REST_V2}/admins`)[0].body).toEqual({
      username: 'z.hart',
      display_name: 'Zoe Hart',
      password: NEW_PASSWORD,
      permissions: ['trunks'],
      read_only: true,
    })
    await expect(page.getByTestId('admin-read-only-badge-z.hart')).toBeVisible()
  })

  test('gives writing back to a read-only administrator', async ({ page, mockApi }) => {
    mockAdminsApi(mockApi, {
      admins: [
        ...ADMINS,
        domainAdmin('c.davis', 'Christopher Davis', ['routes'], {
          read_only: true,
          groups: ['nethvoice3-routes', 'nethvoice3-readonly'],
        }),
      ],
      domainGroups: [
        ...DOMAIN_GROUPS,
        {
          permission: 'read_only',
          group: 'nethvoice3-readonly',
          exists: true,
          members: ['c.davis'],
        },
      ],
      groups: { ...GROUPS, read_only: 'nethvoice3-readonly' },
    })
    await page.goto('./admin-control')
    await expect(page.getByTestId('admin-read-only-badge-c.davis')).toHaveText('Read-only access')
    await expect(page.getByTestId('admin-read-only-badge-a.miller')).toHaveCount(0)
    await expect(groupRow(page, 'read_only')).toContainText('Read-only access')
    await expect(groupRow(page, 'read_only')).toContainText('1 member: c.davis')

    await row(page, 'c.davis').getByRole('button', { name: 'Edit c.davis' }).click()
    const drawer = page.getByRole('dialog', { name: 'Edit access' })
    await expect(drawer.getByRole('radio', { name: /^Read-only access/ })).toBeChecked()
    await expect(drawer.getByRole('checkbox', { name: /^Dialplan/ })).toBeChecked()
    await drawer.getByText('Limited access', { exact: true }).click()
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(toasts(page).getByText('Access updated')).toBeVisible()
    expect(mockApi.callsTo('PUT', `${REST_V2}/admins/c.davis`)[0].body).toEqual({
      permissions: ['routes'],
    })
    await expect(page.getByTestId('admin-read-only-badge-c.davis')).toHaveCount(0)
  })

  test('keeps full access for a read-only administrator of every section', async ({
    page,
    mockApi,
  }) => {
    mockAdminsApi(mockApi, {
      admins: [
        ...ADMINS,
        domainAdmin('c.davis', 'Christopher Davis', ['full_access'], {
          read_only: true,
          groups: ['nethvoice3-admins', 'nethvoice3-readonly'],
        }),
      ],
      groups: { ...GROUPS, read_only: 'nethvoice3-readonly' },
    })
    await page.goto('./admin-control')
    await row(page, 'c.davis').getByRole('button', { name: 'Edit c.davis' }).click()

    const drawer = page.getByRole('dialog', { name: 'Edit access' })
    await expect(drawer.getByRole('radio', { name: /^Read-only access/ })).toBeChecked()
    await expect(drawer.getByRole('checkbox', { name: /^Integrations/ })).toBeChecked()
    await drawer.getByRole('button', { name: 'Cancel' }).click()
    await expect(drawer).toBeHidden()
    await expect(page.getByRole('heading', { name: 'Unsaved changes' })).toHaveCount(0)

    await row(page, 'c.davis').getByRole('button', { name: 'Edit c.davis' }).click()
    await drawer.getByRole('checkbox', { name: /^Integrations/ }).uncheck()
    await drawer.getByRole('checkbox', { name: /^Integrations/ }).check()
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(toasts(page).getByText('Access updated')).toBeVisible()
    expect(mockApi.callsTo('PUT', `${REST_V2}/admins/c.davis`)[0].body).toEqual({
      permissions: ['full_access'],
      read_only: true,
    })
  })

  test('shows a changed access at once while the list is still loading', async ({
    page,
    mockApi,
  }) => {
    const readOnlyAdmin = domainAdmin('c.davis', 'Christopher Davis', ['full_access'], {
      read_only: true,
      groups: ['nethvoice3-admins', 'nethvoice3-readonly'],
    })
    const control = (admin: Admin, members: Record<string, string[]>) => ({
      prefix: 'nethvoice3',
      groups: { ...GROUPS, read_only: 'nethvoice3-readonly' },
      manageable: true,
      reason: null,
      admins: [...ADMINS, admin],
      domain_groups: [
        ...DOMAIN_GROUPS.map((group) => ({
          ...group,
          members: members[group.permission] ?? group.members,
        })),
        {
          permission: 'read_only',
          group: 'nethvoice3-readonly',
          exists: true,
          members: members.read_only ?? ['c.davis'],
        },
      ],
      local_admins: [],
    })
    let release = () => {}
    const released = new Promise<void>((resolve) => (release = resolve))
    let loads = 0
    mockAdminsApi(mockApi)
    mockApi.on('GET', `${REST_V2}/admins`, async () => {
      loads++
      if (loads === 1) {
        return v2({
          access_control: control(readOnlyAdmin, { full_access: ['b.smith', 'c.davis'] }),
        })
      }
      await released
      return v2({
        access_control: control(domainAdmin('c.davis', 'Christopher Davis', ['users', 'routes']), {
          users: ['a.miller', 'c.davis'],
          routes: ['c.davis'],
          read_only: [],
        }),
      })
    })
    await page.goto('./admin-control')
    await expect(page.getByTestId('admin-read-only-badge-c.davis')).toBeVisible()

    await row(page, 'c.davis').getByRole('button', { name: 'Edit c.davis' }).click()
    const drawer = page.getByRole('dialog', { name: 'Edit access' })
    await drawer.getByText('Limited access', { exact: true }).click()
    for (const section of [
      'Dashboard',
      'Users and groups',
      'Trunks',
      'Dialplan',
      'Physical phones',
      'Voice agents',
    ]) {
      await drawer
        .getByRole('checkbox', { name: new RegExp(`^${section}`) })
        .setChecked(section === 'Users and groups' || section === 'Dialplan')
    }
    await drawer.getByRole('checkbox', { name: /^Integrations/ }).setChecked(false)
    await drawer.getByRole('button', { name: 'Save' }).click()
    await expect(toasts(page).getByText('Access updated')).toBeVisible()

    const quickly = { timeout: 2_000 }
    await expect(page.getByTestId('admin-read-only-badge-c.davis')).toHaveCount(0, quickly)
    await expect(row(page, 'c.davis')).toContainText('Users and groups', quickly)
    await expect(row(page, 'c.davis')).toContainText('Dialplan', quickly)
    await expect(groupRow(page, 'routes')).toContainText('1 member: c.davis', quickly)
    await expect(groupRow(page, 'full_access')).toContainText('1 member: b.smith', quickly)
    await expect(groupRow(page, 'read_only')).toContainText('No members', quickly)
    release()
    await page.waitForTimeout(500)
    expect(loads).toBe(1)
    await expect(row(page, 'c.davis')).toContainText('Dialplan')
    await expect(page.getByTestId('admin-read-only-badge-c.davis')).toHaveCount(0)
  })

  test('keeps a saved access when the user domain answers with the previous one', async ({
    page,
    mockApi,
  }) => {
    mockAdminsApi(mockApi)
    await page.goto('./admin-control')
    await row(page, 'a.miller').getByRole('button', { name: 'Edit a.miller' }).click()
    const drawer = page.getByRole('dialog', { name: 'Edit access' })
    await drawer.getByRole('checkbox', { name: /^Physical phones/ }).uncheck()
    await drawer.getByRole('checkbox', { name: /^Integrations/ }).check()
    const accountLoads = mockApi.callsTo('GET', `${REST_V2}/user-domain/accounts`).length
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(toasts(page).getByText('Access updated')).toBeVisible()
    await expect(row(page, 'a.miller')).toContainText('Integrations')
    await expect(row(page, 'a.miller')).not.toContainText('Physical phones')
    await page.waitForTimeout(500)
    await expect(row(page, 'a.miller')).toContainText('Integrations')
    expect(mockApi.callsTo('GET', `${REST_V2}/admins`)).toHaveLength(1)
    await expect
      .poll(() => mockApi.callsTo('GET', `${REST_V2}/user-domain/accounts`).length)
      .toBeGreaterThan(accountLoads)
  })

  test('shows why the server refused a change in the drawer', async ({ page, mockApi }) => {
    mockApi.on(
      'PUT',
      `${REST_V2}/admins/:username`,
      v2Error(403, 'domain_admin', [], 'invented server detail'),
    )
    await page.goto('./admin-control')
    await row(page, 'a.miller').getByRole('button', { name: 'Edit a.miller' }).click()

    const drawer = page.getByRole('dialog', { name: 'Edit access' })
    await drawer.getByRole('checkbox', { name: /^Dashboard/ }).check()
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(drawer.getByText('Cannot save access')).toBeVisible()
    await expect(
      drawer.getByText(
        'Domain administrators are superadmins, with access to everything. You can change them from the Domains and users page of NethServer 8.',
      ),
    ).toBeVisible()
    await expect(drawer.getByText('invented server detail')).toHaveCount(0)
  })

  test('removes a domain administrator', async ({ page, mockApi }) => {
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Actions for a.miller' }).click()
    await page.getByRole('menuitem', { name: 'Revoke' }).click()

    const modal = page.getByRole('dialog', { name: 'Revoke access' })
    await expect(modal).toContainText(
      'a.miller will no longer be able to access the administration and will be signed out at once.',
    )
    await expect(modal).toContainText(
      'The user is removed from the groups that grant access. The account itself is kept in the account provider.',
    )
    await modal.getByRole('button', { name: 'Revoke', exact: true }).click()

    await expect(toasts(page).getByText('Access revoked')).toBeVisible()
    expect(mockApi.callsTo('DELETE', `${REST_V2}/admins/a.miller`)).toHaveLength(1)
    await expect(row(page, 'a.miller')).toHaveCount(0)
  })

  test('deletes a local administrator of an earlier version', async ({ page, mockApi }) => {
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Actions for local account operator' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()

    const modal = page.getByRole('dialog', { name: 'Delete local account' })
    await expect(modal).toContainText('Local account operator will be deleted.')
    await expect(modal).toContainText('The local account is deleted.')
    await modal.getByRole('button', { name: 'Delete', exact: true }).click()

    await expect(toasts(page).getByText('Local account deleted')).toBeVisible()
    await expect(localRow(page, 'operator')).toHaveCount(0)
    expect(mockApi.callsTo('DELETE', `${REST_V2}/admins/operator`)).toHaveLength(1)
  })

  test('shows a failed removal in the modal', async ({ page, mockApi }) => {
    mockApi.on('DELETE', `${REST_V2}/admins/:username`, v2Error(503, 'domain_unavailable'))
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Actions for a.miller' }).click()
    await page.getByRole('menuitem', { name: 'Revoke' }).click()

    const modal = page.getByRole('dialog', { name: 'Revoke access' })
    await modal.getByRole('button', { name: 'Revoke', exact: true }).click()
    await expect(modal.getByText('Cannot revoke access')).toBeVisible()
    await expect(
      modal.getByText("The account provider can't be reached. Try again later."),
    ).toBeVisible()
    await expect(row(page, 'a.miller')).toBeVisible()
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
    await expect(page.getByRole('menuitem', { name: 'Revoke' })).toBeVisible()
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

test.describe('admin control without a manageable account provider', () => {
  test.beforeEach(({ signedIn }) => {
    void signedIn
  })

  test('is read only with an external account provider and tells which groups to create', async ({
    page,
    mockApi,
  }) => {
    const readOnly = { editable: false, removable: false, reason: 'domain_not_manageable' }
    mockAdminsApi(mockApi, {
      manageable: false,
      reason: 'external',
      admins: [
        domainAdmin('Administrator', 'Administrator', ['superadmin'], {
          source: 'domain_admin',
          groups: [],
          editable: false,
          removable: false,
          reason: 'domain_admin',
        }),
        domainAdmin('mario.rossi', 'Mario Rossi', ['users'], readOnly),
      ],
      domainGroups: [
        {
          permission: 'superadmin',
          group: 'Domain Admins',
          exists: true,
          members: ['Administrator'],
        },
        { permission: 'full_access', group: GROUPS.full_access, exists: false, members: [] },
        { permission: 'users', group: 'NethVoice3-Users', exists: true, members: ['mario.rossi'] },
      ],
    })
    await page.goto('./admin-control')

    const notice = page.getByTestId('admin-control-not-manageable')
    await expect(notice).toContainText('Access is managed in the account provider')
    await expect(notice).toContainText(
      'The account provider is external: who can access the administration depends on the groups below, which you create and change in the account provider.',
    )
    await expect(page.getByRole('button', { name: 'Grant access' })).toBeDisabled()
    await expect(row(page, 'mario.rossi')).toContainText('Users and groups')
    await expect(page.getByRole('button', { name: /^Edit/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Actions for (?!local)/ })).toHaveCount(0)
    await page.getByTestId('admin-read-only-mario.rossi').hover()
    await expect(
      page
        .locator('[data-tippy-root]')
        .getByText(
          'The account provider is external: who can access the administration depends on the groups below, which you create and change in the account provider.',
        ),
    ).toBeVisible()

    const groups = page.getByTestId('admin-control-groups')
    await expect(groups).toContainText(
      'Create these groups in the account provider with exactly these names, then add to them the users who need access.',
    )
    await expect(
      groups.getByRole('button', { name: 'NethVoice3-Users', exact: true }),
    ).toBeVisible()
    await expect(groupRow(page, 'users')).toContainText('1 member: mario.rossi')
    await expect(groupRow(page, 'full_access')).toContainText(
      'Create it in the account provider to use it',
    )
    await expect(groupRow(page, 'superadmin')).toContainText('1 member: Administrator')

    const locals = page.getByTestId('local-admins')
    await expect(locals).toContainText(
      'Add a user of the account provider to the groups below in place of each local account, then delete it.',
    )
    await expect(locals.getByRole('button', { name: /^Convert/ })).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: 'Actions for local account operator' }),
    ).toBeVisible()
  })

  test('offers only existing users when the account provider cannot create accounts', async ({
    page,
    mockApi,
  }) => {
    mockAdminsApi(mockApi)
    mockApi.on('GET', `${REST_V2}/user-domain`, v2({ manageable: false, reason: 'external' }))
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Grant access' }).click()

    const drawer = page.getByRole('dialog', { name: 'Grant access' })
    await expect(drawer.getByRole('radio', { name: /^Existing user/ })).toBeChecked()
    await expect(drawer.getByRole('radio', { name: /^New user/ })).toBeDisabled()
    await expect(drawer).toContainText(
      'Users are managed in an external account provider: create the user there.',
    )
    await expect(drawer.getByRole('textbox', { name: 'Username' })).toHaveCount(0)
    await expect(drawer.getByRole('combobox', { name: 'User' })).toBeVisible()
  })

  test('deletes a local administrator while the account provider cannot be reached', async ({
    page,
    mockApi,
  }) => {
    mockAdminsApi(mockApi, { manageable: false, reason: 'unavailable' })
    await page.goto('./admin-control')

    await expect(page.getByRole('button', { name: 'Actions for a.miller' })).toHaveCount(0)
    await expect(
      page.getByTestId('local-admins').getByRole('button', { name: /^Convert/ }),
    ).toHaveCount(0)
    await page.getByRole('button', { name: 'Actions for local account operator' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    const modal = page.getByRole('dialog', { name: 'Delete local account' })
    await modal.getByRole('button', { name: 'Delete', exact: true }).click()

    await expect(localRow(page, 'operator')).toHaveCount(0)
    expect(mockApi.callsTo('DELETE', `${REST_V2}/admins/operator`)).toHaveLength(1)
  })

  test('shows when the groups cannot be read', async ({ page, mockApi }) => {
    mockAdminsApi(mockApi, {
      manageable: false,
      reason: 'unavailable',
      domainGroups: DOMAIN_GROUPS.map((group) => ({ ...group, exists: null, members: null })),
    })
    await page.goto('./admin-control')

    await expect(groupRow(page, 'trunks')).toContainText("Can't be read now")
  })

  test('hides the domain groups when the PBX has no group prefix', async ({ page, mockApi }) => {
    mockAdminsApi(mockApi, {
      prefix: '',
      groups: Object.fromEntries(Object.keys(GROUPS).map((permission) => [permission, ''])),
    })
    await page.goto('./admin-control')

    await expect(row(page, 'a.miller')).toBeVisible()
    await expect(page.getByTestId('admin-control-groups')).toHaveCount(0)
  })

  test('is read only while the account provider cannot be reached', async ({ page, mockApi }) => {
    mockAdminsApi(mockApi, { manageable: false, reason: 'unavailable' })
    await page.goto('./admin-control')

    const notice = page.getByTestId('admin-control-not-manageable')
    await expect(notice).toContainText('Cannot reach the account provider')
    await expect(page.getByRole('button', { name: 'Grant access' })).toBeDisabled()
    await expect(page.getByRole('button', { name: /^Edit/ })).toHaveCount(0)
    await page.getByTestId('admin-read-only-a.miller').hover()
    await expect(
      page
        .locator('[data-tippy-root]')
        .getByText("Access can't be granted, changed or revoked now. Try again later."),
    ).toBeVisible()
  })

  test('reports a load error and retries', async ({ page, mockApi }) => {
    let fail = true
    mockAdminsApi(mockApi)
    mockApi.on('GET', `${REST_V2}/admins`, () =>
      fail
        ? v2Error(500, 'internal_error', [], 'invented failure')
        : v2({
            access_control: {
              prefix: 'nethvoice3',
              groups: GROUPS,
              manageable: true,
              reason: null,
              admins: ADMINS,
            },
          }),
    )
    await page.goto('./admin-control')

    await expect(page.getByText('Cannot retrieve users with access')).toBeVisible()
    fail = false
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(row(page, 'a.miller')).toBeVisible()
  })

  test('keeps the administrators on screen when a refresh fails', async ({ page, mockApi }) => {
    let fail = false
    mockAdminsApi(mockApi)
    mockApi.on('GET', `${REST_V2}/admins`, () =>
      fail
        ? v2Error(500, 'internal_error', [], 'invented failure')
        : v2({
            access_control: {
              prefix: 'nethvoice3',
              groups: GROUPS,
              manageable: true,
              reason: null,
              admins: ADMINS,
            },
          }),
    )
    await page.goto('./admin-control')
    await expect(row(page, 'a.miller')).toBeVisible()

    fail = true
    await page.clock.install()
    await page.clock.runFor(60_000)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

    await expect(page.getByText('Cannot retrieve users with access')).toBeVisible()
    await expect(row(page, 'a.miller')).toBeVisible()
  })

  test('shows the empty state', async ({ page, mockApi }) => {
    mockAdminsApi(mockApi, { admins: [], localAdmins: [] })
    await page.goto('./admin-control')

    await expect(page.getByText('No users with access')).toBeVisible()
    await page.getByRole('button', { name: 'Grant access' }).last().click()
    await expect(
      page.getByRole('dialog', { name: 'Grant access' }).getByRole('combobox', { name: 'User' }),
    ).toBeFocused()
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
    await expect(page).toHaveURL(/\/nethvoice\/integrations(\/[a-z-]+)?$/)
    await expect(toasts(page).getByText('Section not available')).toBeVisible()
    expect(mockApi.callsTo('GET', `${REST_V2}/admins`)).toHaveLength(0)
  })
})

test.describe('admin control on a laptop screen', () => {
  test.use({ locale: 'it-IT', viewport: { width: 1440, height: 900 } })

  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockAdminsApi(mockApi, {
      admins: [
        domainAdmin('administrator', 'Builtin administrator user', ['superadmin'], {
          source: 'domain_admin',
          groups: [],
          editable: false,
          removable: false,
          reason: 'domain_admin',
        }),
        domainAdmin('andrea', 'Andrea', ['full_access']),
        domainAdmin('qa_manual_user', 'qa_manual_user', ['full_access'], { read_only: true }),
      ],
      localAdmins: [],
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
