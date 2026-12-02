//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { expect, mockPermissions, test } from '../fixtures/mockApi'
import { expectReadableDetails } from '../fixtures/readOnlyDetails'
import { ACCOUNTS, mockUserPhonesApi, mockUsersApi } from './users-data'

test.describe('users for a read-only administrator', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockPermissions(mockApi, ['users'], 'viewer', ['users'])
    mockUserPhonesApi(mockApi)
  })

  test('lists the users without the controls that change them', async ({ page, mockApi }) => {
    mockUsersApi(mockApi, {
      orphans: [{ username: 'g.old', extension: '399', devices: [] }],
    })
    await page.goto('./users/users')

    await expect(page.getByTestId('read-only-notice')).toContainText('Read-only access')
    await expect(page.getByTestId('user-a.miller')).toContainText('Anna Miller')
    await expect(page.getByRole('button', { name: 'Create user' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Edit / })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Actions for a.miller' })).toHaveCount(0)
    await expect(page.getByTestId('orphan-extensions-warning')).toBeVisible()
    await expect(page.getByTestId('orphan-extensions-warning').getByRole('button')).toHaveCount(0)

    await page.getByRole('button', { name: 'Actions', exact: true }).click()
    await expect(page.getByRole('menuitem')).toHaveCount(1)
    await expect(page.getByRole('menuitem', { name: 'Export users to CSV' })).toBeVisible()
  })

  test('opens the details of a user with every value readable', async ({ page, mockApi }) => {
    mockUsersApi(mockApi)
    await page.goto('./users/users')
    await page.getByRole('button', { name: 'Details a.miller' }).click()

    const drawer = page.getByRole('dialog', { name: 'Details of a.miller' })
    await expect(drawer.getByRole('textbox', { name: 'Extension' })).toHaveValue('300')
    await expect(drawer.getByRole('textbox', { name: 'Extension' })).not.toBeEditable()
    await expect(drawer.getByRole('textbox', { name: 'First name' })).not.toBeEditable()
    await expect(drawer.getByRole('textbox', { name: 'Mobile number' })).not.toBeEditable()
    await expect(drawer.getByRole('textbox', { name: 'Status' })).toHaveValue('Enabled')
    await expect(drawer.getByRole('textbox', { name: 'Voicemail' })).toHaveValue('Enabled')
    await expect(drawer.getByRole('textbox', { name: 'Profile' })).not.toHaveValue('')
    await expect(drawer.getByRole('textbox', { name: 'Groups' })).toHaveValue('Sales')
    await expect(drawer.getByRole('textbox', { name: 'Devices' })).toHaveValue('Web phone')
    await expect(drawer.getByTestId('user-phone-row').getByRole('textbox')).not.toBeEditable()
    await expect(drawer.getByTestId('user-status-helper')).toHaveCount(0)
    for (const name of [/^Remove/, /^Select all/, /^Deselect all/, 'Add phone']) {
      await expect(drawer.getByRole('button', { name })).toHaveCount(0)
    }
    await expect(drawer.getByRole('button', { name: /^Add group to/ })).toHaveCount(0)
    await expect(drawer.getByRole('button', { name: /^Remove group from/ })).toHaveCount(0)
    await expect(drawer.getByRole('button', { name: 'Save' })).toHaveCount(0)
    await expect(drawer.getByRole('button', { name: 'Cancel' })).toHaveCount(0)
    const phonesInfo = drawer.getByTestId('user-phones-info')
    await drawer.getByRole('textbox', { name: 'Devices' }).focus()
    await page.keyboard.press('Tab')
    await expect(phonesInfo).toBeFocused()
    await expect(phonesInfo).toHaveAccessibleName(/^A user can have up to \d+ devices/)
    await expectReadableDetails(page, drawer)
    await drawer.getByRole('button', { name: 'Close', exact: true }).last().click()
    await expect(drawer).toBeHidden()
  })

  test('shows the name and the email of an administrator account as readable values', async ({
    page,
    mockApi,
  }) => {
    mockUsersApi(mockApi, {
      accounts: ACCOUNTS.map((account) =>
        account.username === 'a.miller'
          ? { ...account, mail: '', admin_access: 'sections' }
          : account,
      ),
    })
    await page.goto('./users/users')
    await page.getByRole('button', { name: 'Details a.miller' }).click()

    const drawer = page.getByRole('dialog', { name: 'Details of a.miller' })
    for (const name of ['First name', 'Last name', 'Email']) {
      await expect(drawer.getByRole('textbox', { name, exact: true })).toBeEnabled()
      await expect(drawer.getByRole('textbox', { name, exact: true })).not.toBeEditable()
    }
    await expect(drawer.getByRole('textbox', { name: 'Email', exact: true })).toHaveValue('')
    await expect(drawer.getByRole('textbox', { name: 'Email', exact: true })).not.toHaveAttribute(
      'placeholder',
      /./,
    )
    await expectReadableDetails(page, drawer)
  })

  test('shows the empty state without the create and import buttons', async ({ page, mockApi }) => {
    mockUsersApi(mockApi, { users: [] })
    await page.goto('./users/users')

    await expect(page.getByText('No users configured', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create user' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Import users from CSV' })).toHaveCount(0)
  })
})
