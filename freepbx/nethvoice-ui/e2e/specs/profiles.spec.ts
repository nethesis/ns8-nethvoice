//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import {
  expect,
  mockPermissions,
  REST_V2,
  test,
  v2,
  v2Users,
  type MockApi,
} from '../fixtures/mockApi'
import { expectReadableDetails } from '../fixtures/readOnlyDetails'
import { PBX_USERS } from './groups-data'
import { PROFILES, rawProfile } from './profiles-data'

const USERS = PBX_USERS.map((user) => ({
  ...user,
  profile: { '2': 3, '3': 4, '4': 1 }[user.id] ?? null,
}))

const PROFILES_PATH = `${REST_V2}/profiles`

const PROFILE_PATH = `${REST_V2}/profiles/:id`

const USER_PROFILE_PATH = `${REST_V2}/users/:username/profile`

const mockProfiles = (
  mockApi: MockApi,
  profiles: unknown[] = PROFILES,
  limit: number | false = false,
) =>
  mockApi
    .on('GET', `${REST_V2}/users`, v2Users(USERS))
    .on('GET', PROFILES_PATH, v2({ profiles }))
    .on(
      'GET',
      `${REST_V2}/license/user-limits`,
      v2({
        configured: 3,
        limit: limit === false ? null : limit,
        configurable: limit === false ? null : 5,
      }),
    )

const card = (page: Page, id: number) => page.locator(`[data-profile="${id}"]`)

const toggle = (page: Page, feature: string) =>
  page.locator(`[data-feature="${feature}"] > div > div label`).first()

const drawerHeading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })

test.describe('profiles', () => {
  test.beforeEach(async ({ signedIn }) => {
    void signedIn
  })

  test('lists the profiles with their users', async ({ page, mockApi }) => {
    mockProfiles(mockApi)
    await page.goto('./users/profiles')

    await expect(card(page, 1)).toContainText('Base profile')
    await expect(card(page, 1)).toContainText('1 user assigned')
    await expect(card(page, 2)).toContainText('No users assigned')
    await expect(card(page, 3)).toContainText('1 user assigned')
    await expect(card(page, 4)).toContainText('Sales team')
    await expect(card(page, 1).getByRole('button', { name: 'Duplicate Base' })).toBeVisible()
    await expect(card(page, 4).getByRole('button', { name: 'Sales team actions' })).toBeVisible()
  })

  test('shows the profiles to a read-only administrator without changing them', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['users'], 'viewer', ['users'])
    mockProfiles(mockApi)
    await page.goto('./users/profiles')

    await expect(page.getByTestId('read-only-notice')).toContainText('Read-only access')
    await expect(card(page, 4)).toContainText('Sales team')
    await expect(page.getByRole('button', { name: 'Create profile' })).toHaveCount(0)
    await expect(card(page, 1).getByRole('button', { name: 'Duplicate Base' })).toHaveCount(0)
    await expect(card(page, 4).getByRole('button', { name: 'Sales team actions' })).toHaveCount(0)
    await expect(card(page, 2).getByRole('button', { name: 'Edit Standard' })).toHaveCount(0)

    await card(page, 2).getByRole('button', { name: 'Details Standard' }).click()
    const drawer = page.getByRole('dialog', { name: 'Details of Standard' })
    await expect(drawer.getByRole('textbox', { name: 'Assign users' })).not.toBeEditable()
    await expect(drawer.getByRole('combobox', { name: 'Assign users' })).toHaveCount(0)
    await expect(drawer.getByRole('button', { name: /^Remove/ })).toHaveCount(0)
    await expect(drawer.getByRole('button', { name: /^Select all/ })).toHaveCount(0)
    await expect(drawer.getByRole('button', { name: /^Add group to/ })).toHaveCount(0)
    await expect(drawer.getByRole('textbox', { name: 'Status' }).first()).toHaveValue(
      /^(Enabled|Disabled)$/,
    )
    const collapsed = drawer.locator('button[aria-expanded="false"]')
    while ((await collapsed.count()) > 0) {
      await collapsed.first().click()
    }
    await expectReadableDetails(page, drawer)
    await expect(drawer.getByRole('button', { name: 'Save' })).toHaveCount(0)
    await drawer.getByRole('button', { name: 'Close', exact: true }).last().click()
    await expect(drawer).toBeHidden()
  })

  test('opens the users of a profile from its counter', async ({ page, mockApi }) => {
    mockProfiles(mockApi)
    await page.goto('./users/profiles')

    await card(page, 3).getByRole('button', { name: '1 user assigned Advanced' }).click()
    await expect(drawerHeading(page, 'Edit Advanced profile')).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Assign users' })).toBeFocused()
  })

  test('filters the profiles', async ({ page, mockApi }) => {
    mockProfiles(mockApi)
    await page.goto('./users/profiles')

    await page.getByRole('textbox', { name: 'Filter profiles' }).fill('sales')
    await expect(page.locator('[data-profile]')).toHaveCount(1)
    await page.getByRole('textbox', { name: 'Filter profiles' }).fill('none')
    await expect(page.getByText('No profiles found')).toBeVisible()
    await expect(page.getByText('Try different or fewer words.')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filter' }).last().click()
    await expect(page.getByRole('textbox', { name: 'Filter profiles' })).toHaveValue('')
    await expect(page.getByText('No profiles found')).toBeHidden()
  })

  test('shows the empty state', async ({ page, mockApi }) => {
    mockProfiles(mockApi, [])
    await page.goto('./users/profiles')

    await expect(page.getByText('No profiles configured')).toBeVisible()
  })

  test('shows a load error and retries', async ({ page, mockApi }) => {
    let fail = true

    mockProfiles(mockApi).on('GET', PROFILES_PATH, () =>
      fail ? { status: 500 } : v2({ profiles: PROFILES }),
    )
    await page.goto('./users/profiles')

    await expect(page.getByText('Cannot retrieve profiles')).toBeVisible()
    fail = false
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(page.locator('[data-profile]')).toHaveCount(4)
  })

  test('keeps the profiles on screen when a refresh fails', async ({ page, mockApi }) => {
    let fail = false

    mockProfiles(mockApi).on('GET', PROFILES_PATH, () =>
      fail ? { status: 500 } : v2({ profiles: PROFILES }),
    )
    await page.goto('./users/profiles')
    await expect(page.locator('[data-profile]')).toHaveCount(4)

    fail = true
    await page.clock.install()
    await page.clock.runFor(60_000)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

    await expect(page.getByText('Cannot retrieve profiles')).toBeVisible()
    await expect(page.locator('[data-profile]')).toHaveCount(4)
  })

  test('opens Create profile only when the profiles are loaded', async ({ page, mockApi }) => {
    let release: () => void = () => undefined
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    mockProfiles(mockApi).on('GET', PROFILES_PATH, async () => {
      await released
      return v2({ profiles: PROFILES })
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('./users/profiles')

    await expect(page.getByTestId('create-profile-loading')).toBeDisabled()
    release()
    await page.getByRole('button', { name: 'Create profile' }).click()

    const menu = page.getByRole('menu')
    await expect(menu.getByRole('menuitem')).toHaveCount(4)
    const box = await menu.boundingBox()
    expect(box?.x).toBeGreaterThanOrEqual(0)
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390)
  })

  test('creates a profile from an existing one', async ({ page, mockApi }) => {
    mockProfiles(mockApi)
      .on('POST', PROFILES_PATH, v2({ id: 5 }, 201))
      .on('PUT', USER_PROFILE_PATH, (request) => v2(request.body))
    await page.goto('./users/profiles')

    await page.getByRole('button', { name: 'Create profile' }).click()
    await page.getByRole('menuitem', { name: 'Standard' }).click()
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Standard (copy)')
    await page.getByRole('textbox', { name: 'Name' }).fill('Marketing')
    await page.getByRole('combobox', { name: 'Assign users' }).click()
    await page.getByRole('option', { name: /b\.smith.*Now in Sales team/ }).click()
    await drawerHeading(page, 'Create profile').click()
    await toggle(page, 'settings.call_forward').click()
    await page.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(drawerHeading(page, 'Create profile')).toBeHidden()
    const [created] = mockApi.callsTo('POST', PROFILES_PATH)
    const expected = rawProfile(2, 'Standard')
    expected.macro_permissions.settings.permissions[1].value = true

    expect(created.body).toEqual({
      name: 'Marketing',
      macro_permissions: Object.fromEntries(
        Object.entries(expected.macro_permissions).map(([name, macro]) => [
          name,
          { value: macro.value, permissions: macro.permissions },
        ]),
      ),
      outbound_routes_permissions: expected.outbound_routes_permissions,
    })
    expect(mockApi.callsTo('PUT', USER_PROFILE_PATH).map((c) => [c.path, c.body])).toEqual([
      [`${REST_V2}/users/b.smith/profile`, { profile_id: 5 }],
    ])
  })

  test('assigns every user to a new profile with Select all', async ({ page, mockApi }) => {
    mockProfiles(mockApi)
      .on('POST', PROFILES_PATH, v2({ id: 5 }, 201))
      .on('PUT', USER_PROFILE_PATH, (request) => v2(request.body))
    await page.goto('./users/profiles')

    await page.getByRole('button', { name: 'Create profile' }).click()
    await page.getByRole('menuitem', { name: 'Standard' }).click()
    await page.getByRole('textbox', { name: 'Name' }).fill('Marketing')
    const toggle = page.getByRole('button', { name: /^(Select|Deselect) all Assign users$/ })
    await expect(toggle).toHaveAccessibleName('Select all Assign users')
    await toggle.click()
    await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(3)
    await expect(toggle).toHaveAccessibleName('Deselect all Assign users')
    await page.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(drawerHeading(page, 'Create profile')).toBeHidden()
    expect(
      mockApi
        .callsTo('PUT', USER_PROFILE_PATH)
        .map((c) => [c.path, c.body])
        .sort(),
    ).toEqual([
      [`${REST_V2}/users/a.miller/profile`, { profile_id: 5 }],
      [`${REST_V2}/users/b.smith/profile`, { profile_id: 5 }],
      [`${REST_V2}/users/c.rossi/profile`, { profile_id: 5 }],
    ])
  })

  test('closes the drawer and tells when a new profile cannot be assigned', async ({
    page,
    mockApi,
  }) => {
    mockProfiles(mockApi)
      .on('POST', PROFILES_PATH, v2({ id: 5 }, 201))
      .on('PUT', USER_PROFILE_PATH, { status: 500, json: { error: 'boom' } })
    await page.goto('./users/profiles')

    await card(page, 1).getByRole('button', { name: 'Duplicate Base' }).click()
    await page.getByRole('textbox', { name: 'Name' }).fill('Marketing')
    await page.getByRole('combobox', { name: 'Assign users' }).click()
    await page.getByRole('option', { name: /b\.smith/ }).click()
    await drawerHeading(page, 'Create profile').click()
    await page.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(drawerHeading(page, 'Create profile')).toBeHidden()
    const toasts = page.getByTestId('toast-notifications')
    await expect(toasts.getByText('Cannot assign the profile to the users')).toBeVisible()
    await expect(toasts.getByText(/Profile Marketing has been created, but/)).toBeVisible()
    expect(mockApi.callsTo('POST', PROFILES_PATH)).toHaveLength(1)
  })

  test('validates the name of a new profile', async ({ page, mockApi }) => {
    mockProfiles(mockApi)
    await page.goto('./users/profiles')

    await card(page, 1).getByRole('button', { name: 'Duplicate Base' }).click()
    await page.getByRole('textbox', { name: 'Name' }).fill('standard')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(page.getByText('A profile with this name already exists')).toBeVisible()

    await page.getByRole('textbox', { name: 'Name' }).fill(' ')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(page.getByText('Enter a name for the profile')).toBeVisible()
    expect(mockApi.callsTo('POST', PROFILES_PATH)).toHaveLength(0)
  })

  test('edits permissions and moves removed users to Base', async ({ page, mockApi }) => {
    mockProfiles(mockApi)
      .on('PUT', PROFILE_PATH, v2())
      .on('PUT', USER_PROFILE_PATH, (request) => v2(request.body))
    await page.goto('./users/profiles')

    await card(page, 3).getByRole('button', { name: 'Edit Advanced' }).click()
    await expect(drawerHeading(page, 'Edit Advanced profile')).toBeVisible()
    await page.getByRole('button', { name: 'Remove a.miller' }).click()
    await expect(page.getByText('Users will be moved to Base profile')).toBeVisible()
    await expect(page.getByText('Do not disturb (DND)', { exact: true })).toBeVisible()

    await toggle(page, 'settings.call_forward').click()
    await page.getByRole('button', { name: 'Outbound calling' }).click()
    await toggle(page, 'route.2').click()
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(drawerHeading(page, 'Edit Advanced profile')).toBeHidden()
    const [update] = mockApi.callsTo('PUT', PROFILE_PATH)
    expect(update.path).toBe(`${REST_V2}/profiles/3`)
    expect(update.body).toMatchObject({
      macro_permissions: {
        settings: {
          value: true,
          permissions: [
            { name: 'dnd', value: true },
            { name: 'call_forward', value: true },
            { name: 'recording', value: false },
          ],
        },
      },
      outbound_routes_permissions: [
        { route_id: 1, name: 'national_it', permission: true },
        { route_id: 2, name: 'cellphone_it', permission: false },
      ],
    })
    expect(mockApi.callsTo('PUT', USER_PROFILE_PATH).map((c) => [c.path, c.body])).toEqual([
      [`${REST_V2}/users/a.miller/profile`, { profile_id: 1 }],
    ])
  })

  test('renames a custom profile and maps the backend errors', async ({ page, mockApi }) => {
    let status = 400
    mockProfiles(mockApi).on('PUT', PROFILE_PATH, () => {
      if (status === 200) {
        return v2()
      }
      return status === 400
        ? {
            status,
            json: {
              code: 400,
              message: 'validation failed',
              data: {
                type: 'validation_error',
                errors: [{ key: 'name', message: 'already_exists' }],
                details: { message: 'A profile with this name already exists' },
              },
            },
          }
        : { status, json: { code: status, message: 'error', data: { type: 'locked' } } }
    })
    await page.goto('./users/profiles')

    await card(page, 1).getByRole('button', { name: 'Edit Base' }).click()
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveCount(0)
    await page.keyboard.press('Escape')

    await card(page, 4).getByRole('button', { name: 'Edit Sales team' }).click()
    const name = page.getByRole('textbox', { name: 'Name' })
    await expect(name).toHaveValue('Sales team')
    await name.fill('standard')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('A profile with this name already exists')).toBeVisible()
    expect(mockApi.callsTo('PUT', PROFILE_PATH)).toHaveLength(0)

    await name.fill('Hotel')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('This name cannot be used for this profile')).toBeVisible()

    await name.fill('Sales')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('A profile with this name already exists')).toBeVisible()
    status = 423
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Another profile change is in progress')).toBeVisible()
    status = 200
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(drawerHeading(page, 'Edit Sales team')).toBeHidden()
    const updates = mockApi.callsTo('PUT', PROFILE_PATH)
    expect(updates.at(-1)?.path).toBe(`${REST_V2}/profiles/4`)
    expect(updates.at(-1)?.body).toMatchObject({ name: 'Sales' })
  })

  test('asks before discarding the changes', async ({ page, mockApi }) => {
    mockProfiles(mockApi)
    await page.goto('./users/profiles')

    await expect(page.getByRole('button', { name: 'Clear filter' })).toHaveCount(0)
    await card(page, 2).getByRole('button', { name: 'Edit Standard' }).click()
    await page.keyboard.press('Escape')
    await expect(drawerHeading(page, 'Edit Standard profile')).toBeHidden()

    await card(page, 2).getByRole('button', { name: 'Edit Standard' }).click()
    await toggle(page, 'settings.call_forward').click()
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Discard changes' }).click()
    await expect(drawerHeading(page, 'Edit Standard profile')).toBeHidden()
  })

  test('warns about privacy when enabling call recording', async ({ page, mockApi }) => {
    mockProfiles(mockApi)
    await page.goto('./users/profiles')

    await card(page, 2).getByRole('button', { name: 'Edit Standard' }).click()
    await expect(page.getByText('Check privacy regulations')).toBeHidden()
    await toggle(page, 'settings.recording').click()
    await expect(page.getByText('Check privacy regulations')).toBeVisible()
  })

  test('enables text to speech', async ({ page, mockApi }) => {
    mockProfiles(mockApi).on('PUT', PROFILE_PATH, v2())
    await page.goto('./users/profiles')

    await card(page, 2).getByRole('button', { name: 'Edit Standard' }).click()
    await page.getByRole('button', { name: 'CTI features' }).click()
    await expect(page.getByText('Generate audio messages (text-to-speech)')).toBeVisible()
    await toggle(page, 'nethvoice_cti.text_to_speech').click()
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(drawerHeading(page, 'Edit Standard profile')).toBeHidden()
    const [update] = mockApi.callsTo('PUT', PROFILE_PATH)
    expect(update.path).toBe(`${REST_V2}/profiles/2`)
    expect(update.body).toMatchObject({
      macro_permissions: {
        nethvoice_cti: {
          value: true,
          permissions: [
            { name: 'privacy', value: false },
            { name: 'text_to_speech', value: true },
          ],
        },
      },
    })
  })

  test('disables the queue manager without a subscription', async ({ page, mockApi }) => {
    mockProfiles(mockApi, PROFILES, 8)
    await page.goto('./users/profiles')

    await card(page, 2).getByRole('button', { name: 'Edit Standard' }).click()
    await page.getByRole('button', { name: 'CTI features' }).click()
    await expect(page.locator('[data-feature="qmanager"] input').first()).toBeDisabled()
    await expect(page.locator('[data-feature="presence_panel"] input').first()).toBeEnabled()
    await page
      .locator('[data-feature="qmanager"]')
      .getByRole('button', { name: 'Available with an active subscription' })
      .hover()
    await expect(
      page.locator('[data-tippy-root]').getByText('Available with an active subscription'),
    ).toBeVisible()
  })

  test('keeps every user of the Base profile', async ({ page, mockApi }) => {
    mockProfiles(mockApi)
    await page.goto('./users/profiles')

    await card(page, 1).getByRole('button', { name: 'Edit Base' }).click()
    await page.getByRole('button', { name: 'Remove c.rossi' }).click()
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Every user needs a profile')).toBeVisible()
    expect(mockApi.callsTo('PUT', PROFILE_PATH)).toHaveLength(0)
  })

  test('keeps every user of the Base profile after Deselect all', async ({ page, mockApi }) => {
    mockProfiles(mockApi)
    await page.goto('./users/profiles')

    await card(page, 1).getByRole('button', { name: 'Edit Base' }).click()
    await page.getByRole('button', { name: 'Select all Assign users' }).click()
    await page.getByRole('button', { name: 'Deselect all Assign users' }).click()
    await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(0)
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Every user needs a profile')).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Assign users' })).toBeFocused()
    expect(mockApi.callsTo('PUT', PROFILE_PATH)).toHaveLength(0)
  })

  test('shows the error of a failed save inside the drawer', async ({ page, mockApi }) => {
    mockProfiles(mockApi).on('PUT', PROFILE_PATH, { status: 500 })
    await page.goto('./users/profiles')

    await card(page, 2).getByRole('button', { name: 'Edit Standard' }).click()
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Cannot save profile')).toBeVisible()
    await expect(drawerHeading(page, 'Edit Standard profile')).toBeVisible()
  })

  test('deletes a profile and moves its users to Base', async ({ page, mockApi }) => {
    mockProfiles(mockApi)
      .on('PUT', USER_PROFILE_PATH, (request) => v2(request.body))
      .on('DELETE', PROFILE_PATH, v2())
    await page.goto('./users/profiles')

    await card(page, 4).getByRole('button', { name: 'Sales team actions' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await expect(page.getByText('Profile Sales team will be permanently deleted.')).toBeVisible()
    await expect(
      page.getByText('The assigned user will be moved to the Base profile.'),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Delete' }).click()

    await expect(page.getByText('Profile Sales team will be permanently deleted.')).toBeHidden()
    expect(
      mockApi.calls.filter((call) => call.method !== 'GET').map((c) => [c.method, c.path, c.body]),
    ).toEqual([
      ['PUT', `${REST_V2}/users/b.smith/profile`, { profile_id: 1 }],
      ['DELETE', `${REST_V2}/profiles/4`, null],
    ])
  })
})
