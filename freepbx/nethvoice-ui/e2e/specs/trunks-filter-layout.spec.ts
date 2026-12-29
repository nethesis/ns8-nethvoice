//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { expect, test } from '../fixtures/mockApi'
import { ISDN_GATEWAY, mockTrunksApi } from './trunks-data'

test.describe('trunks filter on a phone', () => {
  test.use({ locale: 'it-IT', viewport: { width: 390, height: 844 } })

  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockTrunksApi(mockApi, { gateways: [ISDN_GATEWAY] })
  })

  for (const { path, name } of [
    { path: './trunks/voip', name: 'Filtra linee VoIP' },
    { path: './trunks/physical', name: 'Filtra linee fisiche' },
  ]) {
    test(`shows the whole placeholder of the filter of ${path}`, async ({ page }) => {
      await page.goto(path)
      const filter = page.getByRole('textbox', { name })

      await expect(filter).toBeVisible()
      expect(
        await filter.evaluate(async (input: HTMLInputElement) => {
          const style = getComputedStyle(input)
          const font = getComputedStyle(input, '::placeholder').font
          await document.fonts.load(font, input.placeholder)
          const context = document.createElement('canvas').getContext('2d')!
          context.font = font
          const room =
            input.getBoundingClientRect().width -
            parseFloat(style.borderLeftWidth) -
            parseFloat(style.borderRightWidth) -
            parseFloat(style.paddingLeft) -
            parseFloat(style.paddingRight)
          return room - context.measureText(input.placeholder).width
        }),
      ).toBeGreaterThanOrEqual(0)
    })
  }
})
