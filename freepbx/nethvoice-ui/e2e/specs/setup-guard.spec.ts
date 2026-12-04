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

const WIZARD = SETUP_PATH

test.describe('setup wizard: navigation guard', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockApi.allowUnmockedCalls()
  })

  test('keeps a completed wizard away from the setup pages', async ({ page, mockApi }) => {
    for (const path of ['./setup', './setup/system', './setup/summary']) {
      await page.goto(path)
      await expect(page).toHaveURL(/\/nethvoice\/dashboard$/)
    }

    await expect(page.getByRole('button', { name: 'Start setup' })).toHaveCount(0)
    expect(mockApi.callsTo('PUT', WIZARD)).toHaveLength(0)
    expect(mockApi.callsTo('GET', WIZARD)).toHaveLength(3)
  })

  test('reads the wizard state once while navigating inside the app', async ({ page, mockApi }) => {
    await page.goto('./dashboard')
    await expect(page.getByRole('link', { name: 'Users' }).first()).toBeVisible()
    await page.getByRole('link', { name: 'Users' }).first().click()
    await expect(page).toHaveURL(/\/nethvoice\/users/)

    expect(mockApi.callsTo('GET', WIZARD)).toHaveLength(1)
  })

  test('sends the app pages to the saved step while the wizard is in progress', async ({
    page,
    mockApi,
  }) => {
    mockWizardState(mockApi, 3)

    for (const path of ['./dashboard', './account', './users/users']) {
      await page.goto(path)
      await expect(page).toHaveURL(/\/nethvoice\/setup\/trunks$/)
    }
    await expect(page.getByRole('heading', { name: 'Trunks', level: 1 })).toBeVisible()
  })

  for (const step of [2, 3]) {
    test(`resumes at the trunks step from the saved step ${step} of the previous wizard`, async ({
      page,
      mockApi,
    }) => {
      mockWizardState(mockApi, step)

      await page.goto('./dashboard')

      await expect(page).toHaveURL(/\/nethvoice\/setup\/trunks$/)
      await expect(page.getByRole('heading', { name: 'Trunks', level: 1 })).toBeVisible()
      await expect(page.getByText('Step 3/6')).toBeVisible()
      await expect(page.getByRole('button', { name: 'VoIP', exact: true })).toHaveAttribute(
        'aria-current',
        'page',
      )

      await page.goto('./setup/inbound-routes')
      await expect(page).toHaveURL(/\/nethvoice\/setup\/trunks$/)
      expect(mockApi.callsTo('PUT', WIZARD)).toHaveLength(0)
    })
  }

  test('sends the app pages to the first step once the setup was started', async ({
    page,
    mockApi,
  }) => {
    mockWizardState(mockApi, 0)

    for (const path of ['./dashboard', './setup/users']) {
      await page.goto(path)
      await expect(page).toHaveURL(/\/nethvoice\/setup\/system$/)
    }
    await expect(page.getByRole('heading', { name: 'System settings', level: 1 })).toBeVisible()

    await page.goto('./setup')
    await expect(page.getByRole('button', { name: 'Start setup' })).toBeVisible()
  })

  test('does not skip ahead of the saved step but allows the previous ones', async ({
    page,
    mockApi,
  }) => {
    mockWizardState(mockApi, 3)

    await page.goto('./setup/outbound-routes')
    await expect(page).toHaveURL(/\/nethvoice\/setup\/trunks$/)

    await page.goto('./setup/summary')
    await expect(page).toHaveURL(/\/nethvoice\/setup\/trunks$/)

    await page.goto('./setup/users')
    await expect(page).toHaveURL(/\/nethvoice\/setup\/users$/)
    await expect(page.getByText('Step 2/6')).toBeVisible()
  })

  for (const width of [1440, 390]) {
    test(`shows the step label under the current step at ${width} px`, async ({
      page,
      mockApi,
    }) => {
      mockWizardState(mockApi, 3)
      await page.setViewportSize({ width, height: 844 })

      await page.goto('./setup/trunks')

      const progress = page.getByRole('progressbar', { name: 'Setup progress' })
      await expect(progress).toHaveAttribute('aria-valuetext', 'Step 3 of 6: Trunks')
      const bar = await progress.boundingBox()
      const label = await page.getByText('Step 3/6', { exact: true }).boundingBox()
      expect(
        Math.abs(label!.x + label!.width / 2 - (bar!.x + (bar!.width * 5) / 12)),
      ).toBeLessThanOrEqual(1)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
    })
  }

  test('resumes from the saved step when the welcome page is opened again', async ({
    page,
    mockApi,
  }) => {
    mockWizardState(mockApi, 3)

    await page.goto('./setup')
    await page.getByRole('button', { name: 'Start setup' }).click()

    await expect(page).toHaveURL(/\/nethvoice\/setup\/trunks$/)
    await expect(page.getByRole('heading', { name: 'Trunks', level: 1 })).toBeFocused()
    expect(mockApi.callsTo('PUT', WIZARD)).toHaveLength(0)
  })

  test('signs out from the setup', async ({ page, mockApi }) => {
    mockWizardState(mockApi, 3)

    await page.goto('./setup/trunks')
    await page.getByRole('button', { name: 'Sign out' }).click()

    await expect(page).toHaveURL(/\/nethvoice\/login$/)
    expect(mockApi.callsTo('DELETE', `${REST_V2}/sessions/current`)).toHaveLength(1)
    expect(await page.evaluate(() => localStorage.getItem('secretkey'))).toBeNull()
    expect(await page.evaluate(() => localStorage.getItem('nethvoiceSetupCountry'))).toBe('')
  })

  test('keeps help and sign out reachable on a narrow screen', async ({ page, mockApi }) => {
    mockWizardState(mockApi, 3)
    await page.setViewportSize({ width: 390, height: 844 })

    await page.goto('./setup/trunks')

    await expect(page.getByRole('link', { name: 'Need help?' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible()
  })

  test('reports an unknown setup status and never restarts the wizard', async ({
    page,
    mockApi,
  }) => {
    let failing = true
    mockApi.on('GET', WIZARD, () =>
      failing
        ? v2Error(500, 'internal_error', [], 'db down')
        : v2({ setup: { step: 13, in_progress: false } }),
    )

    await page.goto('./setup')

    const error = page.getByTestId('setup-state-error')
    await expect(error).toContainText('Cannot check the setup status')
    await expect(page.getByRole('button', { name: 'Start setup' })).toHaveCount(0)

    failing = false
    await error.getByRole('button', { name: 'Retry' }).click()

    await expect(page).toHaveURL(/\/nethvoice\/dashboard$/)
    expect(mockApi.callsTo('PUT', WIZARD)).toHaveLength(0)
  })

  test('sends superadmin to the setup status error when the wizard state cannot be read', async ({
    page,
    mockApi,
  }) => {
    let failing = true
    mockApi.on('GET', WIZARD, () =>
      failing
        ? v2Error(500, 'internal_error', [], 'db down')
        : v2({ setup: { step: 13, in_progress: false } }),
    )

    for (const path of ['./dashboard', './users/users', './no-access']) {
      await page.goto(path)
      await expect(page).toHaveURL(/\/nethvoice\/setup$/)
      await expect(page.getByTestId('setup-state-error')).toContainText(
        'Cannot check the setup status',
      )
    }
    await expect(page.getByRole('link', { name: 'Users' })).toHaveCount(0)

    failing = false
    await page.getByTestId('setup-state-error').getByRole('button', { name: 'Retry' }).click()
    await expect(page).toHaveURL(/\/nethvoice\/dashboard$/)

    await page.getByRole('link', { name: 'Users' }).first().click()
    await expect(page).toHaveURL(/\/nethvoice\/users/)
    expect(mockApi.callsTo('PUT', WIZARD)).toHaveLength(0)
  })

  test('translates the setup status warning when the status fails before the texts load', async ({
    page,
    mockApi,
  }) => {
    mockApi.on('GET', WIZARD, v2Error(500, 'internal_error', [], 'db down'))
    await page.route('**/src/i18n/en/translation.json*', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await route.continue()
    })

    await page.goto('./dashboard')

    await expect(page).toHaveURL(/\/nethvoice\/setup$/)
    await expect(page.getByTestId('setup-state-error')).toContainText(
      'Cannot check the setup status',
    )
    await expect(page.getByText('Cannot check the setup status')).toHaveCount(2)
    await expect(page.getByText('setup.cannot_check_setup')).toHaveCount(0)
  })

  test('sends a restricted administrator to the pending page when the wizard state cannot be read', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['dashboard'], 'operator')
    let failing = true
    mockApi.on('GET', WIZARD, () =>
      failing
        ? v2Error(500, 'internal_error', [], 'db down')
        : v2({ setup: { step: 13, in_progress: false } }),
    )

    await page.goto('./dashboard')
    await expect(page).toHaveURL(/\/nethvoice\/setup-pending$/)
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toHaveCount(0)

    failing = false
    await page.getByRole('button', { name: 'Check again' }).click()
    await expect(page).toHaveURL(/\/nethvoice\/dashboard$/)
  })

  test('does not restart a wizard completed in another session from the welcome page', async ({
    page,
    mockApi,
  }) => {
    mockWizardState(mockApi, null)

    await page.goto('./setup')
    await expect(page.getByRole('button', { name: 'Start setup' })).toBeVisible()
    mockApi.on('GET', WIZARD, v2({ setup: { step: 13, in_progress: false } }))
    await page.getByRole('button', { name: 'Start setup' }).click()

    await expect(page).toHaveURL(/\/nethvoice\/dashboard$/)
    await expect(page.getByText('Setup already completed')).toBeVisible()
    expect(mockApi.callsTo('PUT', WIZARD)).toHaveLength(0)
  })

  test('does not post from the welcome page when the status cannot be read', async ({
    page,
    mockApi,
  }) => {
    mockWizardState(mockApi, null)

    await page.goto('./setup')
    await expect(page.getByRole('button', { name: 'Start setup' })).toBeVisible()
    mockApi.on('GET', WIZARD, v2Error(500, 'internal_error', [], 'db down'))
    await page.getByRole('button', { name: 'Start setup' }).click()

    await expect(page.getByText('Cannot check the setup status').first()).toBeVisible()
    await expect(page).toHaveURL(/\/nethvoice\/setup$/)
    expect(mockApi.callsTo('PUT', WIZARD)).toHaveLength(0)
  })

  test('never shows the app or starts the phone while a setup page loads', async ({
    page,
    mockApi,
  }) => {
    let release: () => void = () => undefined
    const stateRead = new Promise<void>((resolve) => {
      release = resolve
    })

    mockApi.on('GET', WIZARD, async () => {
      await stateRead
      return v2({ setup: { step: 3, in_progress: true } })
    })

    await page.goto('./setup/trunks')
    await page.waitForTimeout(500)
    await expect(page.getByRole('link', { name: 'Users' })).toHaveCount(0)
    release()

    await expect(page.getByRole('heading', { name: 'Trunks', level: 1 })).toBeVisible()
    await expect(page.getByTestId('phone-island-host')).toHaveCount(0)
    expect(mockApi.callsTo('POST', `${REST_V2}/admin-phone/sessions`)).toHaveLength(0)
    expect(mockApi.callsTo('GET', `${REST_V2}/admin-phone`)).toHaveLength(0)
  })

  test('opens the app from the pending page once the setup is completed', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['dashboard'], 'operator')
    mockWizardState(mockApi, 3)

    await page.goto('./dashboard')
    await expect(page).toHaveURL(/\/nethvoice\/setup-pending$/)

    await page.getByRole('button', { name: 'Check again' }).click()
    await expect(page).toHaveURL(/\/nethvoice\/setup-pending$/)

    mockApi.on('GET', WIZARD, v2({ setup: { step: 13, in_progress: false } }))
    await page.getByRole('button', { name: 'Check again' }).click()

    await expect(page).toHaveURL(/\/nethvoice\/dashboard$/)
  })

  test('checks the setup again by itself on the pending page', async ({ page, mockApi }) => {
    await page.clock.install()
    mockPermissions(mockApi, ['dashboard'], 'operator')
    mockWizardState(mockApi, 3)

    await page.goto('./dashboard')
    await expect(page).toHaveURL(/\/nethvoice\/setup-pending$/)

    mockApi.on('GET', WIZARD, v2({ setup: { step: 13, in_progress: false } }))
    await page.clock.runFor(30_000)

    await expect(page).toHaveURL(/\/nethvoice\/dashboard$/)
  })
})
