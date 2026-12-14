//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { expect, mockPermissions, REST_V2, test, v2 } from '../fixtures/mockApi'
import { USER_LIMITS, v2UserLimits } from './dashboard-data'

test.describe('shell', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockApi.allowUnmockedCalls()
  })

  test('sets the language of the page', async ({ page }) => {
    await page.goto('./dashboard')

    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  })

  test('goes to the dashboard from a page that does not exist', async ({ page }) => {
    await page.goto('./no-such-page')

    await expect(page.getByText('Page not found')).toBeVisible()
    await page.getByRole('button', { name: 'Go to Dashboard' }).click()
    await expect(page).toHaveURL(/\/dashboard$/)
  })

  test.describe('in Italian', () => {
    test.use({ locale: 'it-IT' })

    test('names the dashboard after the preposition', async ({ page }) => {
      await page.goto('./no-such-page')

      await expect(page.getByRole('button', { name: 'Vai alla Dashboard' })).toBeVisible()
    })
  })

  for (const closeWith of ['Escape', 'close button']) {
    test(`returns the focus to the menu button after closing the mobile menu with ${closeWith}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto('./dashboard')

      const open = page.getByRole('button', { name: 'Open sidebar' })
      await open.hover()
      await expect(page.getByRole('tooltip')).toHaveText('Open sidebar')
      await open.click()

      const close = page.getByRole('button', { name: 'Close sidebar' })
      await expect(close).toBeFocused()
      await expect(page.getByRole('tooltip')).toHaveCount(0)

      if (closeWith === 'Escape') {
        await page.keyboard.press('Escape')
      } else {
        await close.hover()
        await expect(page.getByRole('tooltip')).toHaveText('Close sidebar')
        await close.click()
      }

      await expect(close).toHaveCount(0)
      await expect(open).toBeFocused()
    })
  }

  test('shows the shell while the permissions are loading', async ({ page, mockApi }) => {
    let release: () => void = () => undefined
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    mockApi.on('GET', `${REST_V2}/me`, async () => {
      await released
      return v2({ me: { username: 'admin', permissions: ['superadmin'], read_only: [] } })
    })
    await page.goto('./users/users')

    const loading = page.getByTestId('app-loading')
    await expect(loading).toBeVisible()
    await expect(loading).toHaveAccessibleName('Loading…')
    release()

    await expect(loading).toBeHidden()
    await expect(page.getByRole('heading', { name: 'Users and groups', level: 1 })).toBeVisible()
  })

  test('names the notifications button as its tooltip', async ({ page }) => {
    await page.goto('./dashboard')

    const bell = page.getByRole('button', { name: 'Show notifications' })
    await bell.hover()
    await expect(page.getByRole('tooltip')).toHaveText('Show notifications')
  })

  test('marks the current page in the side menu', async ({ page }) => {
    await page.goto('./integrations')

    const navigation = page.getByRole('navigation')
    await expect(
      navigation.getByRole('link', { name: 'Integrations', exact: true }),
    ).toHaveAttribute('aria-current', 'page')
    await expect(
      navigation.getByRole('link', { name: 'Dashboard', exact: true }),
    ).not.toHaveAttribute('aria-current')
  })

  test('lists the side menu as a single list with access control after the integrations', async ({
    page,
  }) => {
    await page.goto('./dashboard')

    const navigation = page.getByRole('navigation')
    await expect(navigation.getByRole('link')).toHaveText([
      'Dashboard',
      'Users and groups',
      'Trunks',
      'Dialplan',
      'Physical phones',
      'Integrations',
      'Access control',
    ])
    await expect(navigation.getByRole('list', { name: 'Telephony' })).toHaveCount(0)
    await expect(navigation.getByRole('list', { name: 'Administration' })).toHaveCount(0)
    await expect(navigation.getByText('Telephony', { exact: true })).toHaveCount(0)
    await expect(navigation.getByText('Administration', { exact: true })).toHaveCount(0)
    await expect(navigation.getByRole('link', { name: 'Settings', exact: true })).toHaveCount(0)
  })

  test('lists the side menu as a single list on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('./admin-control')
    await page.getByRole('button', { name: 'Open sidebar' }).click()

    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('link')).toHaveText([
      'Dashboard',
      'Users and groups',
      'Trunks',
      'Dialplan',
      'Physical phones',
      'Integrations',
      'Access control',
    ])
    await expect(dialog.getByRole('link', { name: 'Access control' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await expect(dialog.getByText('Telephony', { exact: true })).toHaveCount(0)

    await dialog.getByRole('link', { name: 'Integrations' }).click()
    await expect(page).toHaveURL(/\/integrations\//)
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('leads the old settings addresses to the dashboard', async ({ page }) => {
    for (const path of ['./settings', './settings/general']) {
      await page.goto(path)
      await expect(page).toHaveURL(/\/pbx\/dashboard$/)
      await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
    }
    await expect(page.getByText('Section not available')).toHaveCount(0)
  })

  test('shows the instance name in the top bar on Enterprise', async ({ page, mockApi }) => {
    await page.route('**/pbx/config.json', (route) =>
      route.fulfill({ json: { HOSTNAME: 'pbx.example.org', INSTANCE_NAME: 'Milan office' } }),
    )
    mockApi.on('GET', USER_LIMITS, v2UserLimits(5, null))
    await page.goto('./dashboard')

    const subscription = page.getByTestId('topbar-subscription')
    await expect(subscription).toHaveText(/^Enterprise subscription:\s*Milan office$/)
    await subscription.hover()
    await expect(page.getByRole('tooltip', { name: 'Enterprise subscription' })).toBeVisible()
  })

  test('shows the host name in the top bar without an instance name', async ({ page, mockApi }) => {
    await page.route('**/pbx/config.json', (route) =>
      route.fulfill({ json: { HOSTNAME: 'pbx.example.org' } }),
    )
    mockApi.on('GET', USER_LIMITS, v2UserLimits(5, null))
    await page.goto('./dashboard')

    await expect(page.getByTestId('topbar-subscription')).toHaveText(
      /^Enterprise subscription:\s*pbx\.example\.org$/,
    )
  })

  test('hides the subscription in the top bar on Community', async ({ page, mockApi }) => {
    mockApi.on('GET', USER_LIMITS, v2UserLimits(5, 8))
    await page.goto('./dashboard')

    await expect(page.getByTestId('extensions-usage')).toBeVisible()
    await expect(page.getByTestId('topbar-subscription')).toHaveCount(0)
  })

  test('opens the account menu from a single button', async ({ page }) => {
    await page.goto('./dashboard')

    const accountButtons = page.getByRole('button', { name: 'Open account menu' })
    await expect(accountButtons).toHaveCount(1)
    await expect(page.locator('button button')).toHaveCount(0)

    await accountButtons.click()
    await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeVisible()
  })

  test('opens the account menu from the avatar and the chevron as in My Nethesis', async ({
    page,
  }) => {
    await page.goto('./dashboard')
    const accountButton = page.getByRole('button', { name: 'Open account menu' })
    const trigger = page.getByTestId('account-menu')

    await expect(trigger.getByTestId('account-avatar')).toHaveText('A')
    await expect(trigger.locator('svg.fa-chevron-down')).toBeVisible()
    expect(await trigger.evaluate((element) => getComputedStyle(element).padding)).toBe('10px')
    const idle = await trigger.evaluate((element) => getComputedStyle(element).backgroundColor)
    await trigger.hover()
    await expect
      .poll(() => trigger.evaluate((element) => getComputedStyle(element).backgroundColor))
      .not.toBe(idle)

    await accountButton.click()
    const menu = page.getByRole('menu')
    await expect(menu).toBeVisible()
    await expect(menu.getByText('admin', { exact: true })).toBeVisible()
    await expect(menu.getByTestId('account-role')).toHaveText('NethVoice administrator')
    await expect(menu.getByRole('menuitem')).toHaveText([
      'Account settings',
      'Open advanced settings',
      'Switch to compact view',
      'Switch to light theme',
      'Sign out',
    ])
    await expect(menu.locator('hr')).toHaveCount(3)

    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(accountButton).toBeFocused()

    await accountButton.click()
    await expect(menu).toBeVisible()
    await accountButton.click()
    await expect(menu).toBeHidden()

    await accountButton.click()
    await expect(menu).toBeVisible()
    await page.getByRole('main').click({ position: { x: 5, y: 5 } })
    await expect(menu).toBeHidden()
  })

  test('lays out the side menu, the top bar and the page as the Nebula app shell', async ({
    page,
  }) => {
    await page.goto('./dashboard')

    const sideMenu = page.locator('div.lg\\:fixed.lg\\:z-50')
    expect(await sideMenu.boundingBox()).toMatchObject({ width: 288 })
    const menuLinks = page.getByRole('navigation').getByRole('link')
    const firstItem = await menuLinks.nth(0).boundingBox()
    const secondItem = await menuLinks.nth(1).boundingBox()
    expect(firstItem).toMatchObject({ height: 40 })
    expect(secondItem!.y - firstItem!.y - firstItem!.height).toBe(4)
    const separator = page.locator('div.lg\\:h-6.lg\\:w-px')
    expect(await separator.boundingBox()).toMatchObject({ width: 1, height: 24 })
    expect(
      await page.getByRole('main').evaluate((element) => getComputedStyle(element).paddingTop),
    ).toBe('40px')
    const heading = page.getByRole('heading', { level: 1 })
    expect(await heading.evaluate((element) => getComputedStyle(element).fontSize)).toBe('24px')
  })

  for (const [permissions, role] of [
    [['superadmin'], 'NethVoice administrator'],
    [
      ['dashboard', 'users', 'trunks', 'routes', 'phones', 'agents', 'integrations', 'settings'],
      'Administrator',
    ],
    [['dashboard', 'users'], 'Limited access'],
  ] as const) {
    test(`shows the access ${role} in the account menu`, async ({ page, mockApi }) => {
      mockPermissions(mockApi, [...permissions])
      await page.goto('./dashboard')

      await page.getByRole('button', { name: 'Open account menu' }).click()
      await expect(page.getByTestId('account-role')).toHaveText(role)
    })
  }

  for (const [role, permissions] of [
    ['administrator', ['superadmin']],
    ['limited access', ['dashboard', 'users', 'agents']],
  ] as const) {
    test(`asks once whether the voice agents are available (${role})`, async ({
      page,
      mockApi,
    }) => {
      await page.clock.install()
      mockPermissions(mockApi, [...permissions])
      await page.goto('./dashboard')
      const navigation = page.getByRole('navigation')
      await expect(navigation.getByRole('link', { name: 'Dashboard', exact: true })).toBeVisible()

      for (const name of ['Users and groups', 'Dashboard', 'Users and groups']) {
        // Minutes go by between the pages.
        await page.clock.fastForward('02:00')
        await navigation.getByRole('link', { name, exact: true }).click()
        await expect(navigation.getByRole('link', { name, exact: true })).toHaveAttribute(
          'aria-current',
          'page',
        )
      }

      expect(mockApi.callsTo('GET', `${REST_V2}/agents/access`)).toHaveLength(1)
      await expect(navigation.getByRole('link', { name: 'Voice agents' })).toHaveCount(0)
    })
  }

  test('shows limited access without the voice agents section', async ({ page, mockApi }) => {
    mockPermissions(mockApi, ['dashboard', 'users', 'trunks', 'routes', 'phones', 'integrations'])
    await page.goto('./dashboard')

    await page.getByRole('button', { name: 'Open account menu' }).click()
    await expect(page.getByTestId('account-role')).toHaveText('Limited access')
  })

  test('shows the read-only access in the account menu', async ({ page, mockApi }) => {
    mockPermissions(mockApi, ['dashboard', 'users'], 'viewer', ['dashboard', 'users'])
    await page.goto('./dashboard')

    await page.getByRole('button', { name: 'Open account menu' }).click()
    await expect(page.getByTestId('account-role')).toHaveText('Read-only access')
  })

  test('keeps limited access when only some sections are read-only', async ({ page, mockApi }) => {
    mockPermissions(mockApi, ['dashboard', 'users'], 'viewer', ['users'])
    await page.goto('./dashboard')

    await page.getByRole('button', { name: 'Open account menu' }).click()
    await expect(page.getByTestId('account-role')).toHaveText('Limited access')
  })

  test('switches the theme from the account menu', async ({ page }) => {
    await page.goto('./dashboard')
    const html = page.locator('html')
    const accountMenu = page.getByRole('button', { name: 'Open account menu' })

    await expect(page.getByRole('button', { name: /Switch to (light|dark) theme/ })).toHaveCount(0)
    await expect(html).toHaveClass(/\bdark\b/)

    await accountMenu.click()
    await page.getByRole('menuitem', { name: 'Switch to light theme' }).click()
    await expect(html).not.toHaveClass(/\bdark\b/)

    await page.reload()
    await expect(html).not.toHaveClass(/\bdark\b/)
    await accountMenu.click()
    await page.getByRole('menuitem', { name: 'Switch to dark theme' }).click()
    await expect(html).toHaveClass(/\bdark\b/)
  })

  test('switches to the compact view and keeps it after a reload', async ({ page }) => {
    await page.goto('./dashboard')
    const html = page.locator('html')
    const accountMenu = page.getByRole('button', { name: 'Open account menu' })
    const spacing = () =>
      html.evaluate((element) => getComputedStyle(element).getPropertyValue('--spacing').trim())

    await expect(html).not.toHaveClass(/\bcompact\b/)
    expect(await spacing()).toBe('0.25rem')

    await accountMenu.click()
    await page.getByRole('menuitem', { name: 'Switch to compact view' }).click()
    await expect(html).toHaveClass(/\bcompact\b/)
    expect(await spacing()).toBe('0.2rem')

    await page.reload()
    await expect(html).toHaveClass(/\bcompact\b/)
    await accountMenu.click()
    await page.getByRole('menuitem', { name: 'Switch to standard view' }).click()
    await expect(html).not.toHaveClass(/\bcompact\b/)
    expect(await spacing()).toBe('0.25rem')
  })

  test('shows the brand name when the custom logo cannot be loaded', async ({ page }) => {
    await page.route('**/pbx/config.json*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ NAVBAR_LOGO_URL: '/missing-logo.svg' }),
      }),
    )
    await page.route('**/missing-logo.svg', (route) => route.fulfill({ status: 404 }))
    await page.goto('./dashboard')

    await expect(
      page.getByText('NethVoice', { exact: true }).filter({ visible: true }),
    ).toBeVisible()
    await expect(page.getByRole('img', { name: 'NethVoice logo' })).toHaveCount(0)
  })
})
