//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import { expect, REST_V2, test } from '../fixtures/mockApi'
import { v2InboundRoutes } from './routes-data'
import { mockTrunksApi } from './trunks-data'
import { mockUserPhonesApi, mockUsersApi, RAW_USERS } from './users-data'
import { seedDemo, VideoBackend } from './video-sources-data'

const TEST_USERS = Array.from({ length: 11 }, (_, index) => {
  const number = String(index + 1).padStart(2, '0')

  return {
    id: String(100 + index),
    username: `t.user${number}`,
    displayname: `Test User ${number}`,
    default_extension: String(400 + index),
    email: '',
    password: null,
    profile: null,
    devices: [],
  }
})

const INBOUND_ROUTES = {
  destinations: {
    'ivr-1,s,1': {
      destination: 'ivr-1,s,1',
      description: 'Main menu',
      module: 'ivr',
      name: 'IVR',
      edit_url: '',
    },
  },
  routes: [
    { extension: '0212345670', cidnum: '', description: 'Main office', destination: 'ivr-1,s,1' },
    { extension: '0212345671', cidnum: '', description: 'Branch office', destination: 'ivr-1,s,1' },
    { extension: '0212345672', cidnum: '', description: 'Support line', destination: 'ivr-1,s,1' },
  ],
}

const savedViewState = (page: Page, id: string) =>
  page.evaluate(
    (preference) =>
      (JSON.parse(localStorage.getItem('preferences-admin') ?? '{}')[preference] ?? null)?.state ??
      null,
    `${id}ViewState`,
  )

const sideMenuLink = (page: Page, name: string) =>
  page.getByRole('navigation').getByRole('link', { name, exact: true }).first()

test.describe('view state', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockApi.allowUnmockedCalls()
  })

  test('keeps the filter, sort and page of the users after a reload and a navigation', async ({
    page,
    mockApi,
  }) => {
    mockUsersApi(mockApi, { users: [...RAW_USERS, ...TEST_USERS] })
    mockUserPhonesApi(mockApi)
    const rows = page.locator('[data-testid^="user-"]')

    await page.goto('./users/users')
    await page.getByPlaceholder('Filter users').fill('test user')
    await page.getByRole('columnheader', { name: 'Extension' }).click()
    await page.getByRole('columnheader', { name: 'Extension' }).click()
    await page.getByRole('button', { name: 'Go to next page' }).click()
    await expect(rows).toHaveCount(1)
    await expect(page.getByTestId('user-t.user01')).toBeVisible()
    await expect
      .poll(() => savedViewState(page, 'usersTable'))
      .toEqual({ text: 'test user', sortKey: 'mainExtension', sortDescending: true, pageNum: 2 })

    const expectRestored = async () => {
      await expect(page.getByPlaceholder('Filter users')).toHaveValue('test user')
      await expect(rows).toHaveCount(1)
      await expect(page.getByTestId('user-t.user01')).toBeVisible()
      await expect(page.getByText('11 - 11 of 11')).toBeVisible()
    }

    await page.reload()
    await expectRestored()

    await sideMenuLink(page, 'Dashboard').click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await sideMenuLink(page, 'Users and groups').click()
    await expect(page).toHaveURL(/\/users\/users$/)
    await expectRestored()

    await page
      .getByRole('navigation', { name: 'Tabs' })
      .getByRole('button', { name: 'Groups', exact: true })
      .click()
    await expect(page).toHaveURL(/\/users\/groups$/)
    await page
      .getByRole('navigation', { name: 'Tabs' })
      .getByRole('button', { name: 'Users', exact: true })
      .click()
    await expectRestored()

    await page.getByRole('button', { name: 'Reset filters' }).click()
    await expect(page.getByPlaceholder('Filter users')).toHaveValue('')
    await expect
      .poll(() => savedViewState(page, 'usersTable'))
      .toEqual({ sortKey: 'mainExtension', sortDescending: true })

    await page.reload()
    await expect(page.getByPlaceholder('Filter users')).toHaveValue('')
    await expect(rows.first()).toContainText('t.user11')
  })

  test('ignores a saved page beyond the last one', async ({ page, mockApi }) => {
    mockUsersApi(mockApi)
    mockUserPhonesApi(mockApi)
    await page.addInitScript(() => {
      localStorage.setItem(
        'preferences-admin',
        JSON.stringify({ usersTableViewState: { version: 1, state: { pageNum: 4 } } }),
      )
    })

    await page.goto('./users/users')

    await expect(page.locator('[data-testid^="user-"]')).toHaveCount(3)
    await expect(page.getByText('1 - 3 of 3')).toBeVisible()
  })

  test('opens the last trunks tab when the section has no tab', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)

    await page.goto('./trunks')
    await expect(page).toHaveURL(/\/trunks\/voip$/)
    await page
      .getByRole('navigation', { name: 'Tabs' })
      .getByRole('button', { name: 'Physical', exact: true })
      .click()
    await expect(page).toHaveURL(/\/trunks\/physical$/)

    await sideMenuLink(page, 'Dashboard').click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await sideMenuLink(page, 'Trunks').click()
    await expect(page).toHaveURL(/\/trunks\/physical$/)

    await page.goto('./trunks')
    await expect(page).toHaveURL(/\/trunks\/physical$/)
    await expect(
      page
        .getByRole('navigation', { name: 'Tabs' })
        .getByRole('button', { name: 'Physical', exact: true }),
    ).toHaveAttribute('aria-current', 'page')

    await page
      .getByRole('navigation', { name: 'Tabs' })
      .getByRole('button', { name: 'VoIP', exact: true })
      .click()
    await expect(page).toHaveURL(/\/trunks\/voip$/)
    await expect.poll(() => savedViewState(page, 'trunksTabs')).toBeNull()
    await page.goto('./trunks')
    await expect(page).toHaveURL(/\/trunks\/voip$/)
  })

  test('keeps the filter and sort of the inbound routes across tabs and reloads', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('GET', `${REST_V2}/inbound-routes`, v2InboundRoutes(INBOUND_ROUTES))
    const rows = page.getByRole('grid', { name: 'Inbound routes' }).getByRole('row')

    await page.goto('./routes/inbound')
    await expect(rows).toHaveCount(4)
    await page.getByRole('textbox', { name: 'Filter routes' }).fill('office')
    await expect(rows).toHaveCount(3)
    await page.getByRole('button', { name: 'Open sort menu' }).click()
    await page.getByRole('menuitem', { name: 'Descending' }).click()
    await page.keyboard.press('Escape')
    await expect(rows.nth(1)).toContainText('Main office')
    await expect
      .poll(() => savedViewState(page, 'inboundRoutesTable'))
      .toEqual({ text: 'office', sortDescending: true })

    await page
      .getByRole('navigation', { name: 'Tabs' })
      .getByRole('button', { name: 'Outbound', exact: true })
      .click()
    await expect(page).toHaveURL(/\/routes\/outbound$/)
    await page
      .getByRole('navigation', { name: 'Tabs' })
      .getByRole('button', { name: 'Inbound', exact: true })
      .click()
    await expect(page.getByRole('textbox', { name: 'Filter routes' })).toHaveValue('office')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(1)).toContainText('Main office')

    await page.reload()
    await expect(page.getByRole('textbox', { name: 'Filter routes' })).toHaveValue('office')
    await expect(rows.nth(1)).toContainText('Main office')
  })

  test('keeps the video source filters after leaving the tab', async ({ page, mockApi }) => {
    const backend = new VideoBackend()
    seedDemo(backend).install(mockApi)
    const grid = page.getByRole('grid', { name: 'Video sources' })

    await page.goto('./integrations/video-sources')
    await expect(grid.getByRole('row')).toHaveCount(4)
    await page.getByRole('button', { name: 'Open filter Profile' }).click()
    await page.getByRole('checkbox', { name: 'Standard', exact: true }).check()
    await page.keyboard.press('Escape')
    await expect(grid.getByRole('row')).toHaveCount(2)
    await expect
      .poll(() => savedViewState(page, 'videoSourcesTable'))
      .toEqual({ profiles: [expect.any(String)] })

    await page
      .getByRole('navigation', { name: 'Tabs' })
      .getByRole('button', { name: 'Parameterized URLs', exact: true })
      .click()
    await expect(page).toHaveURL(/\/integrations\/parameterized-urls$/)
    await page
      .getByRole('navigation', { name: 'Tabs' })
      .getByRole('button', { name: 'Video sources', exact: true })
      .click()
    await expect(grid.getByRole('row')).toHaveCount(2)
    await expect(grid.getByRole('row', { name: /Parking gate/ })).toBeVisible()

    await page.reload()
    await expect(grid.getByRole('row')).toHaveCount(2)
    await page.getByRole('button', { name: 'Open filter Profile' }).click()
    await expect(page.getByRole('checkbox', { name: 'Standard', exact: true })).toBeChecked()
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: 'Reset filters' }).first().click()
    await expect(grid.getByRole('row')).toHaveCount(4)
    await expect.poll(() => savedViewState(page, 'videoSourcesTable')).toBeNull()
  })

  test('restores the scroll position when coming back to a list', async ({ page, mockApi }) => {
    mockUsersApi(mockApi, { users: [...RAW_USERS, ...TEST_USERS] })
    mockUserPhonesApi(mockApi)
    await page.setViewportSize({ width: 1600, height: 500 })

    await page.goto('./users/users')
    await expect(page.locator('[data-testid^="user-"]')).toHaveCount(10)
    await page.evaluate(() => window.scrollTo(0, 400))
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(400)

    await sideMenuLink(page, 'Dashboard').click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)

    await sideMenuLink(page, 'Users and groups').click()
    await expect(page).toHaveURL(/\/users\/users$/)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(400)

    await sideMenuLink(page, 'Trunks').click()
    await expect(page).toHaveURL(/\/trunks\/voip$/)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
    await page.goBack()
    await expect(page).toHaveURL(/\/users\/users$/)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(400)

    await page.reload()
    await expect(page.locator('[data-testid^="user-"]')).toHaveCount(10)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(400)
    expect(await page.evaluate(() => window.scrollY)).toBeLessThan(500)
  })
})
