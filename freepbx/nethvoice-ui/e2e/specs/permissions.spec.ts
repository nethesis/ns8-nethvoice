//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import {
  expect,
  mockPermissions,
  mockWizardState,
  REST_V2,
  SETUP_PATH,
  test,
  v2,
  v2Error,
} from '../fixtures/mockApi'
import {
  asV2,
  DASHBOARD_COUNTERS,
  DASHBOARD_PHONES,
  GROUPS,
  LIVE_EXTENSIONS,
  LIVE_USERS,
  v2Counters,
  v2Groups,
} from './dashboard-data'
import { mockPhonesApi, TANCREDI } from './phones-data'
import { v2InboundRoutes } from './routes-data'
import { v2Trunks } from './trunks-data'
import { mockUsersApi } from './users-data'

const MENU_SECTIONS = [
  'Dashboard',
  'Users and groups',
  'Trunks',
  'Dialplan',
  'Physical phones',
  'Integrations',
]

test.describe('section permissions', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockApi.allowUnmockedCalls()
  })

  test('shows every section, access control and the legacy links to superadmin', async ({
    page,
  }) => {
    await page.goto('./dashboard')
    const menu = page.getByRole('navigation')

    for (const section of MENU_SECTIONS) {
      await expect(menu.getByRole('link', { name: section, exact: true }).first()).toBeVisible()
    }
    await expect(menu.getByRole('link', { name: 'Access control', exact: true })).toBeVisible()
    await expect(menu.getByRole('link', { name: 'Settings', exact: true })).toHaveCount(0)
    await expect(page.getByTestId('topbar-previous-interface')).toHaveText(
      'Switch to previous interface',
    )
    await page.getByRole('button', { name: 'Open account menu' }).click()
    await expect(page.getByRole('menuitem', { name: 'Go to the previous interface' })).toHaveCount(
      0,
    )
    await expect(page.getByRole('menuitem', { name: 'Open advanced settings' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Settings', exact: true })).toHaveCount(0)
    await expect(page.getByRole('menuitem', { name: 'Account settings' })).toBeVisible()
  })

  test.describe('dashboard only', () => {
    test.beforeEach(({ mockApi }) => {
      mockPermissions(mockApi, ['dashboard'], 'viewer')
      mockApi
        .on('GET', LIVE_EXTENSIONS, asV2('extensions', { json: {} }))
        .on('GET', LIVE_USERS, asV2('users', { json: {} }))
        .on('GET', `${REST_V2}/trunks`, v2Trunks([]))
        .on('GET', `${REST_V2}/inbound-routes`, v2InboundRoutes({ destinations: {}, routes: [] }))
        .on(
          'GET',
          DASHBOARD_COUNTERS,
          v2Counters({ users: 0, trunks: 0, inboundRoutes: 0, outboundRoutes: 0 }),
        )
        .on('GET', GROUPS, v2Groups([]))
    })

    test('shows only the dashboard in the side menu', async ({ page }) => {
      await page.goto('./dashboard')
      const menu = page.getByRole('navigation')

      await expect(menu.getByRole('link', { name: 'Dashboard', exact: true }).first()).toBeVisible()
      for (const section of MENU_SECTIONS.slice(1)) {
        await expect(menu.getByRole('link', { name: section, exact: true })).toHaveCount(0)
      }
    })

    test('shows the restricted page of a forbidden section without loading it', async ({
      page,
      mockApi,
    }) => {
      for (const [path, title] of [
        ['trunks', 'Trunks'],
        ['integrations', 'Integrations'],
        ['users/groups', 'Users and groups'],
        ['routes/visual-plan', 'Visual Plan'],
      ]) {
        await page.goto(`./${path}`)
        await expect(page).toHaveURL(new RegExp(`/pbx/${path}$`))
        await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible()
        await expect(page.getByText('Restricted page')).toBeVisible()
        await expect(
          page.getByText(
            "It seems that you don't have the necessary permissions to view this page.",
          ),
        ).toBeVisible()
        await expect(page.getByRole('button', { name: 'Go to Dashboard' })).toBeVisible()
      }
      await expect(page.getByRole('navigation').getByRole('link')).toHaveText(['Dashboard'])
      expect(
        mockApi.calls
          .map((call) => call.path)
          .filter((path) => /\/(trunks|users|groups|phonebook|inbound-routes)\b/.test(path)),
      ).toEqual([])
    })

    test('leads from the restricted page to the first allowed section with the keyboard', async ({
      page,
    }) => {
      await page.goto('./trunks/physical')
      const button = page.getByRole('button', { name: 'Go to Dashboard' })
      await expect(button).toBeVisible()

      for (let step = 0; step < 20; step++) {
        await page.keyboard.press('Tab')
        if (await button.evaluate((element) => element === document.activeElement)) {
          break
        }
      }
      await expect(button).toBeFocused()
      expect(await button.evaluate((element) => element.matches(':focus-visible'))).toBe(true)
      await page.keyboard.press('Enter')

      await expect(page).toHaveURL(/\/pbx\/dashboard$/)
      await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
      await expect(page.getByText('Restricted page')).toHaveCount(0)
    })

    test('leads the first setup to the dashboard', async ({ page }) => {
      for (const path of ['./setup', './setup/users']) {
        await page.goto(path)
        await expect(page).toHaveURL(/\/pbx\/dashboard$/)
        await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
        await expect(page.getByText('Restricted page')).toHaveCount(0)
      }
    })

    test('opens the dashboard without a notice', async ({ page }) => {
      await page.goto('./dashboard')

      await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible()
      await expect(page.getByText('Restricted page')).toHaveCount(0)
    })

    test('shows the live data cards', async ({ page, mockApi }) => {
      mockApi
        .on(
          'GET',
          LIVE_EXTENSIONS,
          asV2('extensions', {
            json: {
              '300': { exten: '300', name: 'Anna Miller', status: 'online', conversations: {} },
            },
          }),
        )
        .on(
          'GET',
          LIVE_USERS,
          asV2('users', {
            json: {
              'a.miller': {
                name: 'Anna Miller',
                username: 'a.miller',
                main_presence: 'online',
                endpoints: {
                  mainextension: [{ id: '300' }],
                  extension: [{ id: '300', type: 'webrtc' }],
                },
              },
            },
          }),
        )
        .on('GET', `${REST_V2}/trunks`, v2Trunks([]))
        .on('GET', `${REST_V2}/inbound-routes`, v2InboundRoutes({ destinations: {}, routes: [] }))
      await page.goto('./dashboard')

      await expect(page.getByTestId('presence-card').getByTestId('breakdown-online')).toHaveText(
        '1',
      )
      await expect(page.getByTestId('devices-card').getByTestId('breakdown-webPhone')).toHaveText(
        '1',
      )
      await expect(
        page.getByTestId('counter-callsInProgress').getByTestId('counter-value'),
      ).toHaveText('0')
      await expect(page.getByTestId('trunks-card')).toBeVisible()
      await expect(page.getByTestId('inbound-routes-card')).toBeVisible()
      await expect(page.getByText('Live data not available')).toHaveCount(0)
    })

    test('counts the physical phones without the phones section', async ({ page, mockApi }) => {
      mockApi
        .on('GET', `${TANCREDI}/phones`, {
          status: 403,
          json: { type: 'https://nethesis.github.io/tancredi/problems#forbidden' },
        })
        .on(
          'GET',
          DASHBOARD_PHONES,
          asV2('phones', {
            json: { provisioned: 2, pending: 0, unassigned: 1, failed: 0, unknown: 0, total: 3 },
          }),
        )
      await page.goto('./dashboard')

      await expect(
        page.getByTestId('counter-physicalPhones').getByTestId('counter-value'),
      ).toHaveText('3')
      expect(mockApi.callsTo('GET', `${TANCREDI}/phones`)).toHaveLength(0)
    })

    test('hides the legacy wizard and the advanced settings and keeps the account in the account menu', async ({
      page,
    }) => {
      await page.goto('./dashboard')
      await page.getByRole('button', { name: 'Open account menu' }).click()

      await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeVisible()
      await expect(page.getByTestId('topbar-previous-interface')).toHaveCount(0)
      await expect(page.getByTestId('topbar-previous-interface-icon')).toHaveCount(0)
      await expect(page.getByRole('menuitem', { name: 'Open advanced settings' })).toHaveCount(0)
      await expect(page.getByRole('menuitem', { name: 'Settings', exact: true })).toHaveCount(0)
      await expect(page.getByRole('menuitem', { name: 'Account settings' })).toBeVisible()
    })

    test('opens the API keys of the account and leads the old settings addresses to the dashboard', async ({
      page,
      mockApi,
    }) => {
      mockApi.on('GET', `${REST_V2}/me/api-keys`, v2({ api_keys: [] }))
      await page.goto('./settings/api-keys')

      await expect(page).toHaveURL(/\/pbx\/account\/api-keys$/)
      await expect(page.getByRole('heading', { name: 'API keys' })).toBeVisible()
      expect(mockApi.callsTo('GET', `${REST_V2}/settings/language`)).toHaveLength(0)

      for (const path of ['./settings', './settings/general']) {
        await page.goto(path)
        await expect(page).toHaveURL(/\/pbx\/dashboard$/)
      }
      expect(mockApi.callsTo('GET', `${REST_V2}/settings/language`)).toHaveLength(0)
    })

    test('blocks the app while the setup is not completed', async ({ page, mockApi }) => {
      mockWizardState(mockApi, 3)

      for (const path of ['./dashboard', './setup', './setup/system']) {
        await page.goto(path)
        await expect(page).toHaveURL(/\/pbx\/setup-pending$/)
      }
      await expect(page.getByText('Setup not completed')).toBeVisible()
      expect(mockApi.callsTo('PUT', SETUP_PATH)).toHaveLength(0)

      await page.getByRole('button', { name: 'Sign out' }).click()
      await expect(page).toHaveURL(/\/pbx\/login/)
    })
  })

  test.describe('permissions changed while signed in', () => {
    let permissions: string[] = []

    test.beforeEach(({ mockApi }) => {
      permissions = ['dashboard', 'users', 'trunks']
      mockUsersApi(mockApi).on('GET', `${REST_V2}/me`, () =>
        v2({ me: { username: 'operator', permissions, read_only: [] } }),
      )
    })

    test('restricts a section that the server refuses and updates the menu', async ({
      page,
      mockApi,
    }) => {
      await page.goto('./users/users')
      await expect(page.getByTestId('user-a.miller')).toBeVisible()

      permissions = ['dashboard', 'trunks']
      mockApi.on('POST', `${REST_V2}/users/sync`, {
        status: 403,
        json: { code: 403, message: 'Forbidden: missing permission', data: { type: 'forbidden' } },
      })
      await page.getByRole('button', { name: 'Actions', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Synchronize users' }).click()

      await expect(page.getByText('Restricted page')).toBeVisible()
      await expect(page).toHaveURL(/\/pbx\/users\/users$/)
      await expect(page.getByTestId('user-a.miller')).toHaveCount(0)
      await expect(page.getByRole('link', { name: 'Users and groups', exact: true })).toHaveCount(0)
      await expect(page.getByRole('link', { name: 'Trunks', exact: true })).toBeVisible()

      await page.getByRole('button', { name: 'Go to Dashboard' }).click()
      await expect(page).toHaveURL(/\/pbx\/dashboard$/)
    })

    test('reads the permissions again when the window is shown again', async ({ page }) => {
      await page.clock.install()
      await page.goto('./users/users')
      await expect(page.getByTestId('user-a.miller')).toBeVisible()
      await expect(page.getByRole('link', { name: 'Trunks', exact: true })).toBeVisible()

      permissions = ['dashboard', 'users']
      await page.clock.fastForward(61_000)
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

      await expect(page.getByRole('link', { name: 'Trunks', exact: true })).toHaveCount(0)
      await expect(page).toHaveURL(/\/pbx\/users\/users$/)
    })
  })

  test('gives a read-only administrator the sections but never the setup nor the access control', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['routes', 'trunks'], 'viewer', ['routes', 'trunks'])
    mockApi.on('GET', `${REST_V2}/outbound-routes`, v2({ routes: [] }))
    await page.goto('./trunks')

    await expect(page.getByTestId('read-only-notice')).toContainText('Read-only access')
    const menu = page.getByRole('navigation')
    await expect(menu.getByRole('link', { name: 'Trunks', exact: true })).toBeVisible()
    await expect(menu.getByRole('link', { name: 'Dialplan', exact: true })).toBeVisible()
    await expect(menu.getByRole('link', { name: 'Access control' })).toHaveCount(0)

    for (const path of ['./setup', './setup/users']) {
      await page.goto(path)
      await expect(page).toHaveURL(/\/pbx\/trunks/)
    }
    await page.goto('./admin-control')
    await expect(page).toHaveURL(/\/pbx\/admin-control$/)
    await expect(page.getByRole('heading', { name: 'Access control', level: 1 })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Go to Trunks' })).toBeVisible()
  })

  test('opens the first allowed section after sign in', async ({ page, mockApi }) => {
    mockPermissions(mockApi, ['routes', 'trunks'], 'operator')
    await page.goto('./')

    await expect(page).toHaveURL(/\/pbx\/trunks/)
    await expect(page.getByRole('navigation').getByRole('link', { name: 'Dialplan' })).toHaveCount(
      1,
    )
    await expect(page.getByText('Restricted page')).toHaveCount(0)
  })

  test('offers the Visual Plan but not FreePBX to a routes administrator', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['routes'], 'operator')
    mockApi.on(
      'GET',
      `${REST_V2}/inbound-routes`,
      v2InboundRoutes({
        destinations: {},
        routes: [{ extension: '0211111', cidnum: '', description: 'Main', destination: '' }],
      }),
    )
    await page.goto('./routes/inbound')

    const rows = page.getByRole('grid', { name: 'Inbound routes' }).getByRole('row')
    await expect(rows.nth(1)).toContainText('0211111')
    await expect(page.getByRole('button', { name: /Create route/ }).first()).toBeVisible()
    await expect(rows.nth(1).getByRole('button', { name: /Edit/ })).toBeVisible()
    await expect(rows.nth(1).getByRole('button', { name: /Open the menu of route/ })).toBeVisible()

    await page.goto('./routes/outbound')
    await expect(page.getByRole('button', { name: 'Advanced settings' })).toHaveCount(0)
    expect(mockApi.callsTo('POST', `${REST_V2}/freepbx-sessions`)).toHaveLength(0)
    expect(mockApi.callsTo('POST', `${REST_V2}/freepbx-sessions`)).toHaveLength(0)
  })

  test('keeps a phones administrator signed in when Tancredi denies a call', async ({
    page,
    mockApi,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem('secretkey', JSON.stringify({ user: 'operator', hash: 'e2e-secret' }))
    })
    mockPermissions(mockApi, ['phones'], 'operator')
    mockPhonesApi(mockApi)
    mockApi.on('GET', `${TANCREDI}/models`, {
      status: 403,
      json: {
        type: 'https://nethesis.github.io/tancredi/problems#forbidden',
        title: 'Access to resource is forbidden with current client privileges',
      },
    })
    await page.goto('./phones/models')

    await expect(page.getByText('Cannot retrieve models')).toBeVisible()
    await expect(page).toHaveURL(/\/pbx\/phones\/models$/)
  })

  test.describe('no sections', () => {
    test.beforeEach(({ mockApi }) => {
      mockPermissions(mockApi, [], 'nobody')
    })

    test('shows the no access page', async ({ page }) => {
      for (const path of ['./dashboard', './trunks', './']) {
        await page.goto(path)
        await expect(page).toHaveURL(/\/pbx\/no-access$/)
      }
      await expect(page.getByText('No sections available')).toBeVisible()
      await expect(page.getByRole('navigation').getByRole('link')).toHaveCount(0)
    })
  })

  test('fails closed when the permissions cannot be loaded', async ({ page, mockApi }) => {
    let available = false
    mockApi.on('GET', `${REST_V2}/me`, () =>
      available
        ? v2({ me: { username: 'admin', permissions: ['superadmin'], read_only: [] } })
        : v2Error(500, 'internal_error'),
    )
    await page.goto('./trunks')

    await expect(page).toHaveURL(/\/pbx\/no-access$/)
    await expect(page.getByText('Cannot retrieve your permissions')).toBeVisible()
    await expect(page.getByRole('navigation').getByRole('link')).toHaveCount(0)

    available = true
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(page).toHaveURL(/\/pbx\/dashboard$/)
  })
})

test.describe('side menu of a limited administrator', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockApi.allowUnmockedCalls()
  })

  test('shows only the pages of its sections, without access control', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['routes', 'trunks'], 'operator')
    await page.goto('./trunks')

    const menu = page.getByRole('navigation').first()
    await expect(menu.getByRole('link')).toHaveText(['Trunks', 'Dialplan'])
    await expect(menu.getByRole('link', { name: 'Access control', exact: true })).toHaveCount(0)
  })

  test('keeps the menu of its sections on the restricted page of another one', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['routes', 'trunks'], 'operator')
    for (const [path, title] of [
      ['phones', 'Physical phones'],
      ['admin-control', 'Access control'],
    ]) {
      await page.goto(`./${path}`)

      await expect(page).toHaveURL(new RegExp(`/pbx/${path}$`))
      await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible()
      await expect(page.getByRole('navigation').first().getByRole('link')).toHaveText([
        'Trunks',
        'Dialplan',
      ])
      await page.getByRole('button', { name: 'Go to Trunks' }).click()
      await expect(page).toHaveURL(/\/pbx\/trunks/)
      await expect(page.getByRole('heading', { name: 'Trunks', level: 1 })).toBeVisible()
    }
    expect(mockApi.callsTo('GET', `${REST_V2}/admins`)).toHaveLength(0)
  })

  test('shows only the dashboard to an administrator of the dashboard only', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['dashboard'], 'viewer')
    await page.goto('./dashboard')

    const menu = page.getByRole('navigation')
    await expect(menu.getByRole('link')).toHaveText(['Dashboard'])
  })
})
