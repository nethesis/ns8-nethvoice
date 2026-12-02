//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Locator, Page } from '@playwright/test'
import { expect } from '@playwright/test'

const FIELDS = 'input:not([type="hidden"]), textarea, select'

export async function expectReadableDetails(page: Page, details: Locator) {
  const fields = details.locator(FIELDS)
  const count = await fields.count()

  expect(count, 'the details show their values in fields').toBeGreaterThan(0)
  await expect(details.locator('fieldset:disabled')).toHaveCount(0)
  await expect(details.getByRole('switch')).toHaveCount(0)
  await expect(details.getByRole('combobox')).toHaveCount(0)
  await expect(details.getByRole('radio')).toHaveCount(0)
  await expect(details.getByRole('checkbox')).toHaveCount(0)

  const ids: string[] = []

  for (let index = 0; index < count; index++) {
    const field = fields.nth(index)
    await expect(field).toBeEnabled()
    await expect(field).toHaveAttribute('readonly', /.*/)
    await expect(field).toHaveCSS('opacity', '1')
    expect(
      await field.evaluate((element) =>
        element.matches(':placeholder-shown') && element.getAttribute('placeholder')
          ? element.getAttribute('placeholder')
          : null,
      ),
      'an empty value shows no placeholder',
    ).toBeNull()
    ids.push(
      await field.evaluate(
        (element, position) => (element.id ||= `details-field-${position}`),
        index,
      ),
    )
  }
  await fields.first().focus()
  const reached = new Set<string>()

  for (let step = 0; step < count * 4 + 20 && reached.size < ids.length; step++) {
    const active = await page.evaluate(() => document.activeElement?.id ?? '')

    if (ids.includes(active)) {
      reached.add(active)
    }
    await page.keyboard.press('Tab')
  }
  expect([...reached].sort(), 'Tab reaches every value of the details').toEqual([...ids].sort())
  await expect(details.getByText('Optional', { exact: true })).toHaveCount(0)
}
