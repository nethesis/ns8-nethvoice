//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures/mockApi'
import { ACCOUNTS, mockUserPhonesApi, mockUsersApi, RAW_USERS } from './users-data'

const LONG_USER = {
  ...RAW_USERS[0],
  id: '21',
  username: 'qa_manual_user',
  displayname: 'qa_manual_user',
  default_extension: '206',
}

const LONG_ACCOUNT = {
  username: 'qa_manual_user',
  display_name: 'qa_manual_user',
  mail: '',
  locked: true,
  domain_admin: false,
  admin_access: 'full_access',
}

const overflowOf = (page: Page, username: string) =>
  page.getByTestId(`user-${username}`).evaluate((row) => {
    const name = row.querySelector<HTMLElement>('[data-user-name]')
    const clipped: string[] = []

    if (!name || name.scrollWidth > name.clientWidth) {
      clipped.push('name')
    }
    for (
      let element: HTMLElement | null = row.closest('table');
      element && element !== document.body;
      element = element.parentElement
    ) {
      if (element.scrollWidth > element.clientWidth + 1) {
        clipped.push(element.tagName)
      }
    }
    const rowBox = row.getBoundingClientRect()
    for (const button of Array.from(row.querySelectorAll('button'))) {
      const box = button.getBoundingClientRect()
      if (box.width > 0 && box.right > rowBox.right + 1) {
        clipped.push(button.textContent?.trim() ?? 'button')
      }
    }
    return clipped
  })

test.describe('users table layout', () => {
  test.use({ locale: 'it-IT' })

  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockUserPhonesApi(mockApi)
    mockUsersApi(mockApi, {
      users: [...RAW_USERS, LONG_USER],
      accounts: [...ACCOUNTS, LONG_ACCOUNT],
    })
  })

  test('shows the read-only access of an administrator', async ({ page, mockApi }) => {
    mockUsersApi(mockApi, {
      users: [...RAW_USERS, LONG_USER],
      accounts: [...ACCOUNTS, { ...LONG_ACCOUNT, locked: false, read_only: true }],
    })
    await page.goto('./users/users')
    const row = page.getByTestId('user-qa_manual_user')

    await expect(row.getByTestId('admin-read-only-badge-qa_manual_user')).toHaveText(
      'Accesso in sola lettura',
    )
    await expect(row.getByTestId('admin-badge-qa_manual_user')).toHaveText('Amministratore')
    await expect(page.getByTestId('admin-read-only-badge-a.miller')).toHaveCount(0)
  })

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1024, height: 768 },
    { width: 390, height: 844 },
  ]) {
    test(`fits a disabled administrator at ${viewport.width} px`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await page.goto('./users/users')
      const row = page.getByTestId('user-qa_manual_user')

      await expect(row.getByTestId('disabled-badge-qa_manual_user')).toBeVisible()
      await expect(row.getByTestId('admin-badge-qa_manual_user')).toBeVisible()
      await expect(row.getByRole('button', { name: /^Modifica/ })).toBeVisible()
      await expect.poll(() => overflowOf(page, 'qa_manual_user')).toEqual([])
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(0)
    })
  }
})
