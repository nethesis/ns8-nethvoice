//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { expect, mockPermissions, REST_V2, test, v2Users } from '../fixtures/mockApi'
import {
  ASSIGNED_MAC,
  DEFAULTS,
  mockPhonesApi,
  mockStoredDefaults,
  mockStoredPhoneModels,
  REST,
  TANCREDI,
  TANCREDI_MODELS,
  TANCREDI_PHONES,
  UNASSIGNED_MAC,
} from './phones-data'

const PHONE_EXISTS = {
  status: 409,
  contentType: 'application/problem+json',
  json: {
    type: 'https://nethesis.github.io/tancredi/problems/#phone-exists',
    title: 'The phone mac address is already registered',
  },
}

test.describe('physical phones: inventory', () => {
  test.beforeEach(({ signedIn }) => {
    void signedIn
  })

  for (const width of [1440, 390]) {
    test(`keeps long phone details inside the page at ${width} px`, async ({ page, mockApi }) => {
      const macs = Array.from(
        { length: 12 },
        (_, index) => `00-15-65-AB-CE-${String(index).padStart(2, '0')}`,
      )
      const longModel = 'yealink-T58W-Pro-with-camera-and-expansion-module-for-reception'
      const users = macs.map((mac, index) => ({
        id: String(index + 10),
        username: `headquarters.reception.desk.operator.number.${index}`,
        displayname: `Maria Alessandra Giovanna Bartholomew-Montgomery ${index}`,
        default_extension: String(400 + index),
        email: '',
        profile: 3,
        devices: [
          {
            id: index + 100,
            type: 'physical',
            extension: String(91400 + index),
            mac: mac.replaceAll('-', ':'),
            vendor: 'Yealink',
            model: longModel,
            line: 1,
            srtp: 0,
          },
        ],
      }))
      mockPhonesApi(mockApi, {
        phones: macs.map((mac) => ({
          mac,
          model: longModel,
          display_name: 'Yealink',
          model_url: `${TANCREDI}/models/${longModel}`,
          phone_url: `${TANCREDI}/phones/${mac}`,
        })),
      })
        .on('GET', `${REST}/users/:all`, { json: users })
        .on('GET', `${REST_V2}/users`, v2Users(users))
      await page.setViewportSize({ width, height: 900 })
      await page.goto('./phones/phones')

      await expect(
        page.getByText('Maria Alessandra Giovanna Bartholomew-Montgomery 0'),
      ).toBeVisible()
      const overflow = await page.evaluate(() => ({
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        scrolled: Array.from(document.querySelectorAll('main *')).filter(
          (element) =>
            element.scrollWidth > element.clientWidth + 1 &&
            ['auto', 'scroll'].includes(getComputedStyle(element).overflowX),
        ).length,
      }))
      expect(overflow).toEqual({ page: 0, scrolled: 0 })

      const menu = page.getByRole('button', { name: 'Open the menu of phone 00:15:65:AB:CE:00' })
      for (const control of [menu, page.getByRole('button', { name: 'Go to next page' })]) {
        const box = await control.boundingBox()
        expect(box && box.x + box.width).toBeLessThanOrEqual(width)
      }
    })
  }

  test('copies the MAC address with its copy button', async ({ page, context, mockApi }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    mockPhonesApi(mockApi)
    await page.goto('./phones/phones')

    const copyButton = page.getByRole('button', {
      name: 'Copy MAC address 00:15:65:AB:CD:01',
      exact: true,
    })
    await copyButton.hover()
    await expect(page.getByRole('tooltip', { name: 'Copy MAC address' })).toBeVisible()

    await copyButton.click()
    await expect(page.getByRole('tooltip', { name: 'Copied!' })).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('00:15:65:AB:CD:01')
  })

  test('names the section Devices and its first tab Phones', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi)
    await page.goto('./phones/phones')

    await expect(page.getByRole('heading', { name: 'Devices', level: 1 })).toBeVisible()
    await expect(page).toHaveTitle(/^Devices - /)
    await expect(
      page.getByRole('navigation').getByRole('link', { name: 'Devices', exact: true }).first(),
    ).toBeVisible()
    await expect(page.getByRole('link', { name: 'Phones', exact: true })).toBeVisible()
    await expect(page.getByText('Physical phones', { exact: true })).toHaveCount(0)
  })

  test('lists phones with model, user and encryption', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi)
    await page.goto('./phones/phones')

    const assigned = page.getByRole('row', { name: /00:15:65:AB:CD:01/ })
    await expect(assigned).toContainText('Yealink T46')
    await expect(assigned).toContainText('Anna Miller')
    await expect(assigned).toContainText('a.miller · 91300')
    await expect(assigned).toContainText('Not encrypted')
    await expect(assigned.locator('svg[data-icon="lock-open"]')).toHaveCount(1)
    await expect(assigned.locator('svg[data-icon="lock"]')).toHaveCount(0)
    await expect(assigned).toContainText('Registered')
    await expect(assigned).toContainText('192.0.2.10 · Yealink SIP-T46U 108.86.0.45')

    const unassigned = page.getByRole('row', { name: /0C:38:3E:00:00:02/ })
    await expect(unassigned).toContainText('Fanvil X4U')
    await expect(unassigned).toContainText('Unassigned')
    expect(await page.content()).not.toContain('invented-sip-secret')
  })

  test('shows the registration status to an administrator with only the phones section', async ({
    page,
    mockApi,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem('secretkey', JSON.stringify({ user: 'operator', hash: 'e2e-secret' }))
    })
    mockPermissions(mockApi, ['phones'], 'operator')
    mockPhonesApi(mockApi)
    await page.goto('./phones/phones')

    const assigned = page.getByRole('row', { name: /00:15:65:AB:CD:01/ })
    await expect(assigned).toContainText('Registered')
    await expect(assigned).toContainText('192.0.2.10 · Yealink SIP-T46U 108.86.0.45')
    await expect(page.getByTestId('live-data-unavailable')).toHaveCount(0)
  })

  test('keeps the phones when the registration status cannot be loaded', async ({
    page,
    mockApi,
  }) => {
    mockPhonesApi(mockApi)
    mockApi.on('GET', `${REST}/dashboard/live/extensions`, {
      status: 502,
      json: { message: 'The CTI server answered with an error' },
    })
    await page.goto('./phones/phones')

    await expect(page.getByTestId('live-data-unavailable')).toContainText('Live data not available')
    await expect(page.getByRole('row', { name: /00:15:65:AB:CD:01/ })).toContainText('Anna Miller')
  })

  test('filters phones by text and user', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi)
    await page.goto('./phones/phones')
    await expect(page.getByRole('row')).toHaveCount(3)

    await page.getByRole('textbox', { name: 'Filter phones' }).fill('miller')
    await expect(page.getByRole('row')).toHaveCount(2)
    await expect(page.getByRole('row', { name: /Anna Miller/ })).toBeVisible()

    await page.getByRole('textbox', { name: 'Filter phones' }).fill('nothing-matches')
    await expect(page.getByText('No phones found')).toBeVisible()
    await page.getByRole('button', { name: 'Reset filters' }).last().click()
    await expect(page.getByRole('row')).toHaveCount(3)

    await page.getByRole('button', { name: 'Open filter Status' }).click()
    await page.getByRole('checkbox', { name: 'Registered', exact: true }).check()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('row')).toHaveCount(2)
    await expect(page.getByRole('row', { name: /00:15:65:AB:CD:01/ })).toBeVisible()
  })

  test('disables adding and editing phones when the defaults cannot be loaded', async ({
    page,
    mockApi,
  }) => {
    mockPhonesApi(mockApi).on('GET', `${TANCREDI}/defaults`, { status: 500, json: { title: 'x' } })
    await page.goto('./phones/phones')

    await expect(page.getByText('Cannot retrieve the default settings of the phones')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add phones' })).toBeDisabled()
    await expect(
      page.getByRole('row', { name: /00:15:65:AB:CD:01/ }).getByRole('button', { name: /Edit/ }),
    ).toBeDisabled()
  })

  test('shows the empty state and changes the admin password of the phones', async ({
    page,
    mockApi,
  }) => {
    mockStoredDefaults(mockPhonesApi(mockApi, { phones: [] })).on(
      'POST',
      `${REST}/physicalextensions/adminpw`,
      { status: 200 },
    )
    await page.goto('./phones/phones')

    await expect(page.getByText('No phones configured')).toBeVisible()
    await expect(page.getByText('A default admin password is currently in use.')).toBeVisible()
    await page.getByRole('button', { name: 'Change admin password' }).click()

    const drawer = page.getByRole('dialog')
    await expect(
      drawer.getByText(/^Updating the password may affect .*CTI features$/),
    ).toBeVisible()
    await expect(drawer.getByText('Changes will apply after the next provisioning.')).toBeVisible()
    await drawer.getByLabel('New password', { exact: true }).fill('weak')
    await drawer.getByLabel('Confirm password').fill('weak')
    await drawer.getByRole('button', { name: 'Change password' }).click()
    await expect(drawer.getByText('The password does not meet the requirements')).toBeVisible()

    await drawer.getByLabel('New password', { exact: true }).fill('Phones-2026!')
    await drawer.getByLabel('Confirm password').fill('Phones-2026?')
    await drawer.getByRole('button', { name: 'Change password' }).click()
    await expect(drawer.getByText('Passwords do not match')).toBeVisible()
    expect(mockApi.callsTo('PATCH', `${TANCREDI}/defaults`)).toHaveLength(0)

    await drawer.getByLabel('Confirm password').fill('Phones-2026!')
    await drawer.getByRole('button', { name: 'Change password' }).click()

    await expect(page.getByText('Admin password updated')).toBeVisible()
    expect(mockApi.callsTo('PATCH', `${TANCREDI}/defaults`)[0].body).toEqual({
      adminpw: 'Phones-2026!',
    })
    expect(mockApi.callsTo('POST', `${REST}/physicalextensions/adminpw`)[0].body).toEqual({
      password: 'Phones-2026!',
    })
  })

  test('hides the admin password action when a custom password is in use', async ({
    page,
    mockApi,
  }) => {
    mockPhonesApi(mockApi, { phones: [] }).on('GET', `${TANCREDI}/defaults`, {
      json: { ...DEFAULTS, adminpw: 'Custom-2026!' },
    })
    await page.goto('./phones/phones')

    await expect(page.getByText('No phones configured')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add phones' })).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Change admin password' })).toHaveCount(0)
  })

  test('restores the previous admin password when the PBX update fails', async ({
    page,
    mockApi,
  }) => {
    mockStoredDefaults(mockPhonesApi(mockApi, { phones: [] })).on(
      'POST',
      `${REST}/physicalextensions/adminpw`,
      { status: 500, json: {} },
    )
    await page.goto('./phones/phones')

    await page.getByRole('button', { name: 'Change admin password' }).click()
    const drawer = page.getByRole('dialog')
    await drawer.getByLabel('New password', { exact: true }).fill('Phones-2026!')
    await drawer.getByLabel('Confirm password').fill('Phones-2026!')
    await drawer.getByRole('button', { name: 'Change password' }).click()

    await expect(drawer.getByText('Cannot change password')).toBeVisible()
    expect(mockApi.callsTo('PATCH', `${TANCREDI}/defaults`).map((call) => call.body)).toEqual([
      { adminpw: 'Phones-2026!' },
      { adminpw: 'invented-admin' },
    ])
  })

  test('shows Updating only when a refresh takes more than half a second', async ({
    page,
    mockApi,
  }) => {
    let release = () => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    mockPhonesApi(mockApi)
    await page.clock.install()
    await page.goto('./phones/phones')
    await expect(page.getByRole('row', { name: /00:15:65:AB:CD:01/ })).toBeVisible()
    await page.clock.pauseAt(Date.now() + 10_000)

    mockApi.on('GET', `${TANCREDI}/phones`, async () => {
      await released
      return { json: TANCREDI_PHONES }
    })
    const calls = mockApi.callsTo('GET', `${TANCREDI}/phones`).length
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect
      .poll(() => mockApi.callsTo('GET', `${TANCREDI}/phones`).length)
      .toBeGreaterThan(calls)
    await expect(page.getByText('Updating…')).toHaveCount(0)

    await page.clock.runFor(600)
    await expect(page.getByText('Updating…')).toBeVisible()
    await expect(page.getByRole('row', { name: /00:15:65:AB:CD:01/ })).toBeVisible()

    release()
  })

  test('keeps the phones on screen when a refresh fails', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi)
    await page.clock.install()
    await page.goto('./phones/phones')
    await expect(page.getByRole('row', { name: /00:15:65:AB:CD:01/ })).toBeVisible()
    await page.clock.pauseAt(Date.now() + 10_000)

    mockApi.on('GET', `${TANCREDI}/phones`, { status: 500, json: { title: 'Internal error' } })
    const calls = mockApi.callsTo('GET', `${TANCREDI}/phones`).length
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect
      .poll(() => mockApi.callsTo('GET', `${TANCREDI}/phones`).length)
      .toBeGreaterThan(calls)

    await expect(page.getByText('Cannot retrieve phones')).toBeVisible()
    await expect(page.getByRole('row', { name: /00:15:65:AB:CD:01/ })).toBeVisible()
  })

  test('reports a load error and retries', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi, { phonesStatus: 500, phones: { title: 'Internal error' } })
    await page.goto('./phones/phones')

    await expect(page.getByText('Cannot retrieve phones')).toBeVisible()
    mockPhonesApi(mockApi)
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(page.getByRole('row', { name: /00:15:65:AB:CD:01/ })).toBeVisible()
  })

  test('adds phones in two steps and assigns one to a user', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi)
      .on('POST', `${TANCREDI}/phones`, (request) => ({
        status: 201,
        json: { mac: (request.body as { mac: string }).mac },
      }))
      .on('POST', `${REST}/physicalextensions`, (request) => ({
        json: (request.body as { mainextension?: string }).mainextension
          ? { extension: '91301' }
          : undefined,
      }))
      .on('POST', `${REST}/phones/rps/:mac`, { status: 200 })
      .on('POST', `${REST}/extensions/:extension/srtp/:enabled`, { status: 200 })
    await page.goto('./phones/phones')

    await page.getByRole('button', { name: 'Add phones' }).click()
    const modal = page.getByRole('dialog')
    await modal.getByRole('button', { name: 'Next' }).click()
    await expect(modal.getByText('Enter at least one MAC address')).toBeVisible()

    await modal
      .getByRole('textbox', { name: 'MAC addresses' })
      .fill('00:15:65:ab:cd:01\n001565ABCD02\n0c-38-3e-00-00-09')
    await modal.getByRole('button', { name: 'Next' }).click()

    await expect(modal.getByText('3 phones to configure')).toBeVisible()
    await expect(modal.getByText('A phone with this MAC address already exists')).toBeVisible()
    await modal.getByRole('button', { name: 'Remove 00:15:65:AB:CD:01' }).click()
    await expect(modal.getByText('2 phones to configure')).toBeVisible()

    await modal.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(modal.getByText('Select a model for each phone', { exact: true })).toHaveCount(2)

    const firstRow = modal.getByTestId('phone-row-0')
    await firstRow.getByRole('combobox').nth(0).click()
    await page.getByRole('option', { name: 'Yealink T54' }).click()
    await firstRow.getByRole('combobox').nth(1).click()
    await page.getByRole('option', { name: /John Smith/ }).click()

    const secondRow = modal.getByTestId('phone-row-1')
    await secondRow.getByRole('combobox').nth(0).click()
    await page.getByRole('option', { name: 'Fanvil X4U', exact: true }).click()

    await modal.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page.getByText('Phones added')).toBeVisible()
    await expect(modal).toHaveCount(0)

    expect(mockApi.callsTo('POST', `${TANCREDI}/phones`).map((call) => call.body)).toEqual([
      { mac: '00-15-65-AB-CD-02', model: 'yealink-T54', display_name: 'Yealink' },
      { mac: '0C-38-3E-00-00-09', model: 'fanvil-X4U', display_name: 'Fanvil' },
    ])
    expect(mockApi.callsTo('POST', `${REST}/physicalextensions`).map((call) => call.body)).toEqual([
      {
        mac: '00-15-65-AB-CD-02',
        model: 'yealink-T54',
        line: null,
        web_user: 'admin',
        web_password: 'invented-admin',
      },
      {
        mac: '00-15-65-AB-CD-02',
        model: 'yealink-T54',
        mainextension: '301',
        clear_temporary: true,
        line: null,
        web_user: 'admin',
        web_password: 'invented-admin',
      },
      {
        mac: '0C-38-3E-00-00-09',
        model: 'fanvil-X4U',
        line: null,
        web_user: 'admin',
        web_password: 'invented-admin',
      },
    ])
    expect(mockApi.callsTo('POST', `${REST}/phones/rps/:mac`).map((call) => call.path)).toEqual([
      `${REST}/phones/rps/00-15-65-AB-CD-02`,
      `${REST}/phones/rps/0C-38-3E-00-00-09`,
    ])
    expect(mockApi.callsTo('POST', `${REST}/phones/rps/:mac`).map((call) => call.body)).toEqual([
      null,
      null,
    ])
    expect(mockApi.callsTo('GET', `${TANCREDI}/phones/:mac`)).toHaveLength(0)
    expect(mockApi.callsTo('POST', `${REST}/extensions/:extension/srtp/:enabled`)[0].path).toBe(
      `${REST}/extensions/91301/srtp/true`,
    )
  })

  test('validates the MAC addresses before the second step', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi)
    await page.goto('./phones/phones')

    await page.getByRole('button', { name: 'Add phones' }).click()
    const modal = page.getByRole('dialog')
    const macs = modal.getByRole('textbox', { name: 'MAC addresses' })
    await macs.fill('FF:FF:FF:FF:FF:FF\n0011.2233.4455\nxyz')
    await modal.getByRole('button', { name: 'Next' }).click()
    await expect(modal.getByText('Enter valid MAC addresses: FF:FF:FF:FF:FF:FF, xyz')).toBeVisible()

    await macs.fill(Array.from({ length: 12 }, (_, index) => `bad-${index + 1}`).join('\n'))
    await modal.getByRole('button', { name: 'Next' }).click()
    await expect(
      modal.getByText(
        'Enter valid MAC addresses: bad-1, bad-2, bad-3, bad-4, bad-5, bad-6, bad-7, bad-8, bad-9, bad-10 and 2 more',
      ),
    ).toBeVisible()

    await macs.fill(Array.from({ length: 11 }, (_, index) => `bad-${index + 1}`).join('\n'))
    await modal.getByRole('button', { name: 'Next' }).click()
    await expect(modal.getByText(/bad-10 and 1 more$/)).toBeVisible()

    await macs.fill('0011.2233.4455\n00 11 22 33 44 56')
    await modal.getByRole('button', { name: 'Next' }).click()
    await expect(modal.getByText('2 phones to configure')).toBeVisible()
    await expect(modal.getByTestId('phone-row-0').getByRole('textbox')).toHaveValue(
      '00:11:22:33:44:55',
    )
    await expect(modal.getByTestId('phone-row-1').getByRole('textbox')).toHaveValue(
      '00:11:22:33:44:56',
    )
  })

  test('counts a phone added without its user and does not add it again', async ({
    page,
    mockApi,
  }) => {
    mockPhonesApi(mockApi)
      .on('POST', `${TANCREDI}/phones`, (request) => ({
        status: 201,
        json: { mac: (request.body as { mac: string }).mac },
      }))
      .on('POST', `${REST}/phones/rps/:mac`, { status: 200 })
      .on('POST', `${REST}/physicalextensions`, (request) =>
        (request.body as { mainextension?: string }).mainextension
          ? { status: 500, json: { status: "There aren't available extension numbers" } }
          : { json: undefined },
      )
    await page.goto('./phones/phones')

    await page.getByRole('button', { name: 'Add phones' }).click()
    const modal = page.getByRole('dialog')
    await modal.getByRole('textbox', { name: 'MAC addresses' }).fill('00:15:65:00:00:07')
    await modal.getByRole('button', { name: 'Next' }).click()
    const row = modal.getByTestId('phone-row-0')
    await row.getByRole('combobox').nth(0).click()
    await page.getByRole('option', { name: 'Yealink T54' }).click()
    await row.getByRole('combobox').nth(1).click()
    await page.getByRole('option', { name: /John Smith/ }).click()
    await modal.getByRole('button', { name: 'Add', exact: true }).click()

    await expect(page.getByText('Phone added', { exact: true })).toBeVisible()
    await expect(page.getByText('Phone not assigned', { exact: true })).toBeVisible()
    await expect(modal).toHaveCount(0)
    expect(mockApi.callsTo('POST', `${TANCREDI}/phones`)).toHaveLength(1)
  })

  test('asks before discarding the typed MAC addresses', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi)
    await page.goto('./phones/phones')

    const addPhones = page.getByRole('button', { name: 'Add phones' })
    await addPhones.click()
    const modal = page.getByRole('dialog', { name: 'Add phones' })
    const macs = modal.getByRole('textbox', { name: 'MAC addresses' })
    await macs.fill('00:15:65:00:00:08')
    await page.keyboard.press('Escape')

    const discard = page.getByRole('dialog', { name: 'Unsaved changes' })
    await expect(discard.getByRole('heading', { name: 'Unsaved changes' })).toBeVisible()
    await discard.getByRole('button', { name: 'Keep editing' }).click()
    await expect(discard).toHaveCount(0)
    await expect(macs).toHaveValue('00:15:65:00:00:08')

    await page.keyboard.press('Escape')
    await discard.getByRole('button', { name: 'Discard changes' }).click()

    await expect(modal).toHaveCount(0)
    await expect(addPhones).toBeFocused()
    expect(mockApi.callsTo('POST', `${TANCREDI}/phones`)).toHaveLength(0)
  })

  test('closes Add phones without asking when nothing was typed', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi)
    await page.goto('./phones/phones')

    await page.getByRole('button', { name: 'Add phones' }).click()
    const modal = page.getByRole('dialog', { name: 'Add phones' })
    await expect(modal.getByRole('textbox', { name: 'MAC addresses' })).toBeFocused()
    await page.keyboard.press('Escape')

    await expect(modal).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: 'Unsaved changes' })).toHaveCount(0)
  })

  test('keeps the modal open while phones are being added', async ({ page, mockApi }) => {
    let release: () => void = () => undefined
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    mockPhonesApi(mockApi)
      .on('POST', `${TANCREDI}/phones`, async (request) => {
        await pending
        return { status: 201, json: { mac: (request.body as { mac: string }).mac } }
      })
      .on('POST', `${REST}/phones/rps/:mac`, { status: 200 })
      .on('POST', `${REST}/physicalextensions`, { json: undefined })
    await page.goto('./phones/phones')

    await page.getByRole('button', { name: 'Add phones' }).click()
    const modal = page.getByRole('dialog')
    await modal.getByRole('textbox', { name: 'MAC addresses' }).fill('00:15:65:00:00:08')
    await modal.getByRole('button', { name: 'Next' }).click()
    await modal.getByTestId('phone-row-0').getByRole('combobox').nth(0).click()
    await page.getByRole('option', { name: 'Yealink T54' }).click()
    await modal.getByRole('button', { name: 'Add', exact: true }).click()

    await expect(modal.getByText('Adding phone 1 of 1…')).toBeVisible()
    await page.keyboard.press('Escape')
    await modal.getByRole('button', { name: 'Cancel' }).click()
    await expect(modal.getByText('Adding phone 1 of 1…')).toBeVisible()
    release()
    await expect(page.getByText('Phone added', { exact: true })).toBeVisible()
    await expect(modal).toHaveCount(0)
  })

  test('keeps the option menus of the last phone inside the modal', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi)
    await page.goto('./phones/phones')

    await page.getByRole('button', { name: 'Add phones' }).click()
    const modal = page.getByRole('dialog')
    await modal
      .getByRole('textbox', { name: 'MAC addresses' })
      .fill('00:11:22:33:44:55\n00:11:22:33:44:56')
    await modal.getByRole('button', { name: 'Next' }).click()

    const lastRow = modal.getByTestId('phone-row-1')
    await lastRow.getByRole('combobox').nth(0).click()
    const listbox = page.getByRole('listbox')
    await expect(listbox.getByRole('option')).toHaveCount(TANCREDI_MODELS.length)

    const clipped = await listbox.evaluate((element) => {
      const bottom = element.getBoundingClientRect().bottom
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (
          getComputedStyle(parent).overflow !== 'visible' &&
          parent.getBoundingClientRect().bottom < bottom
        ) {
          return true
        }
      }
      return false
    })
    expect(clipped).toBe(false)

    await page.getByRole('option', { name: 'Snom D785' }).click()
    await expect(lastRow.getByRole('combobox').nth(0)).toHaveValue('Snom D785')
  })

  test('shows a duplicate MAC reported by Tancredi on its row', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi).on('POST', `${TANCREDI}/phones`, PHONE_EXISTS)
    await page.goto('./phones/phones')

    await page.getByRole('button', { name: 'Add phones' }).click()
    const modal = page.getByRole('dialog')
    await modal.getByRole('textbox', { name: 'MAC addresses' }).fill('E0:E6:56:00:00:07')
    await modal.getByRole('button', { name: 'Next' }).click()
    await modal.getByRole('combobox', { name: 'Model', exact: true }).click()
    await page.getByRole('option', { name: 'Snom D785' }).click()
    await modal.getByRole('button', { name: 'Add', exact: true }).click()

    await expect(modal.getByText('A phone with this MAC address already exists')).toBeVisible()
    expect(mockApi.callsTo('POST', `${REST}/physicalextensions`)).toHaveLength(0)
  })

  test('edits model, user and encryption of a phone', async ({ page, mockApi }) => {
    mockStoredPhoneModels(mockPhonesApi(mockApi))
      .on('PATCH', `${REST}/physicalextensions/:mac`, { status: 200 })
      .on('POST', `${REST}/extensions/:extension/srtp/:enabled`, { status: 200 })
    await page.goto('./phones/phones')

    await page
      .getByRole('row', { name: /00:15:65:AB:CD:01/ })
      .getByRole('button', { name: /Edit/ })
      .click()
    const drawer = page.getByRole('dialog')
    await expect(drawer.getByRole('textbox', { name: 'MAC address' })).toHaveValue(
      '00:15:65:AB:CD:01',
    )
    await drawer.getByRole('combobox', { name: 'Model' }).click()
    await page.getByRole('option', { name: 'Yealink T54' }).click()
    await expect(drawer.getByRole('checkbox')).not.toBeChecked()
    await expect(drawer.getByText('Encryption is disabled')).toBeVisible()
    await expect(drawer.getByText('This phone will use an insecure connection.')).toBeVisible()
    await drawer.getByText('Disabled', { exact: true }).click()
    await expect(drawer.getByRole('checkbox')).toBeChecked()
    await expect(drawer.getByText('Encryption is disabled')).toHaveCount(0)
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Phone updated')).toBeVisible()
    expect(mockApi.callsTo('PATCH', `${TANCREDI}/phones/:mac`)[0]).toMatchObject({
      path: `${TANCREDI}/phones/${ASSIGNED_MAC}`,
      body: { model: 'yealink-T54' },
    })
    expect(mockApi.callsTo('PATCH', `${REST}/physicalextensions/:mac`)[0]).toMatchObject({
      path: `${REST}/physicalextensions/${ASSIGNED_MAC}`,
      body: { model: 'yealink-T54' },
    })
    expect(mockApi.callsTo('POST', `${REST}/extensions/:extension/srtp/:enabled`)[0].path).toBe(
      `${REST}/extensions/91300/srtp/true`,
    )
  })

  test('asks before discarding the changes to a phone', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi)
    await page.goto('./phones/phones')

    await page
      .getByRole('row', { name: /00:15:65:AB:CD:01/ })
      .getByRole('button', { name: /Edit/ })
      .click()
    const heading = page.getByRole('heading', { name: 'Edit phone' })
    await page.getByRole('combobox', { name: 'Model' }).click()
    await page.getByRole('option', { name: 'Yealink T54' }).click()
    await page.getByRole('button', { name: 'Cancel' }).click()

    await expect(page.getByRole('heading', { name: 'Unsaved changes' })).toBeVisible()
    await page.getByRole('button', { name: 'Keep editing' }).click()
    await expect(page.getByRole('combobox', { name: 'Model' })).toHaveValue('Yealink T54')

    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('button', { name: 'Discard changes' }).click()
    await expect(heading).toBeHidden()
  })

  test('removes the user of a phone by deleting its extension', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi).on('DELETE', `${REST}/physicalextensions/:id`, { status: 200 })
    await page.goto('./phones/phones')

    await page
      .getByRole('row', { name: /00:15:65:AB:CD:01/ })
      .getByRole('button', { name: /Edit/ })
      .click()
    const drawer = page.getByRole('dialog')
    await drawer.getByRole('combobox', { name: /^User/ }).fill('')
    await drawer.getByRole('combobox', { name: /^User/ }).press('Escape')
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Phone updated')).toBeVisible()
    expect(mockApi.callsTo('DELETE', `${REST}/physicalextensions/:id`)[0].path).toBe(
      `${REST}/physicalextensions/91300`,
    )
  })

  test('assigns the new user before removing the previous extension', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi)
      .on('POST', `${REST}/physicalextensions`, { json: { extension: '91301' } })
      .on('POST', `${REST}/extensions/:extension/srtp/:enabled`, { status: 200 })
      .on('DELETE', `${REST}/physicalextensions/:id`, { status: 200 })
    await page.goto('./phones/phones')

    await page
      .getByRole('row', { name: /00:15:65:AB:CD:01/ })
      .getByRole('button', { name: /Edit/ })
      .click()
    const drawer = page.getByRole('dialog')
    await drawer.getByRole('combobox', { name: /^User/ }).click()
    await page.getByRole('option', { name: /John Smith/ }).click()
    await expect(
      drawer.getByText('User: Anna Miller (a.miller) → John Smith (j.smith).'),
    ).toBeVisible()
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Phone updated')).toBeVisible()
    const writes = mockApi.calls
      .filter((call) => call.method !== 'GET')
      .map((call) => `${call.method} ${call.path}`)
    expect(writes).toEqual([
      `POST ${REST}/physicalextensions`,
      `POST ${REST}/extensions/91301/srtp/false`,
      `DELETE ${REST}/physicalextensions/91300`,
    ])
  })

  test('reports a model change that the PBX did not store', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi)
      .on('PATCH', `${TANCREDI}/phones/:mac`, { json: {} })
      .on('GET', `${TANCREDI}/phones/:mac`, { json: { mac: ASSIGNED_MAC, model: 'yealink-T46' } })
    await page.goto('./phones/phones')

    await page
      .getByRole('row', { name: /00:15:65:AB:CD:01/ })
      .getByRole('button', { name: /Edit/ })
      .click()
    const drawer = page.getByRole('dialog')
    await drawer.getByRole('combobox', { name: 'Model' }).click()
    await page.getByRole('option', { name: 'Yealink T54' }).click()
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(drawer.getByText('The PBX did not save the changes. Try again.')).toBeVisible()
    await expect(drawer.getByRole('combobox', { name: 'Model' })).toHaveValue('Yealink T54')
    await expect(page.getByText('Phone updated')).toHaveCount(0)
    expect(mockApi.callsTo('PATCH', `${REST}/physicalextensions/:mac`)).toHaveLength(0)
  })

  test('closes the drawer and refreshes the phones after an incomplete reassignment', async ({
    page,
    mockApi,
  }) => {
    mockPhonesApi(mockApi)
      .on('POST', `${REST}/physicalextensions`, { json: { extension: '91301' } })
      .on('POST', `${REST}/extensions/:extension/srtp/:enabled`, { status: 200 })
      .on('DELETE', `${REST}/physicalextensions/:id`, {
        status: 500,
        json: { title: 'Cannot delete the extension' },
      })
    await page.goto('./phones/phones')

    await page
      .getByRole('row', { name: /00:15:65:AB:CD:01/ })
      .getByRole('button', { name: /Edit/ })
      .click()
    const drawer = page.getByRole('dialog')
    await drawer.getByRole('combobox', { name: /^User/ }).click()
    await page.getByRole('option', { name: /John Smith/ }).click()
    const phoneLoads = mockApi.callsTo('GET', `${TANCREDI}/phones`).length
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('Cannot complete the phone assignment')).toBeVisible()
    await expect(
      page.getByText(/Check the phone in the list before changing it again/),
    ).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Edit phone' })).toBeHidden()
    await expect
      .poll(() => mockApi.callsTo('GET', `${TANCREDI}/phones`).length)
      .toBeGreaterThan(phoneLoads)
    expect(mockApi.callsTo('POST', `${REST}/physicalextensions`)).toHaveLength(1)
  })

  test('keeps the previous user when the new assignment fails', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi).on('POST', `${REST}/physicalextensions`, {
      status: 500,
      json: { status: "There aren't available extension numbers" },
    })
    await page.goto('./phones/phones')

    await page
      .getByRole('row', { name: /00:15:65:AB:CD:01/ })
      .getByRole('button', { name: /Edit/ })
      .click()
    const drawer = page.getByRole('dialog')
    await drawer.getByRole('combobox', { name: /^User/ }).click()
    await page.getByRole('option', { name: /John Smith/ }).click()
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(drawer.getByText('Cannot save phone')).toBeVisible()
    expect(mockApi.callsTo('DELETE', `${REST}/physicalextensions/:id`)).toHaveLength(0)
  })

  test('shows the error of a failed save inside the drawer', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi).on('PATCH', `${TANCREDI}/phones/:mac`, {
      status: 500,
      json: { title: 'Storage failure' },
    })
    await page.goto('./phones/phones')

    await page
      .getByRole('row', { name: /0C:38:3E:00:00:02/ })
      .getByRole('button', { name: /Edit/ })
      .click()
    const drawer = page.getByRole('dialog')
    await expect(drawer.getByRole('checkbox')).toBeDisabled()
    await drawer.getByRole('combobox', { name: 'Model' }).click()
    await page.getByRole('option', { name: 'Reception desk' }).click()
    await drawer.getByRole('button', { name: 'Save' }).click()

    await expect(drawer.getByText('Cannot save phone')).toBeVisible()
    await expect(
      drawer.getByText('The server could not complete the request (error 500). Try again later.'),
    ).toBeVisible()
    await expect(drawer.getByText(/Storage failure/)).toHaveCount(0)
  })

  test('deletes a phone from Tancredi and from the PBX', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi)
      .on('DELETE', `${TANCREDI}/phones/:mac`, { status: 204 })
      .on('DELETE', `${REST}/physicalextensions/:id`, { status: 200 })
    await page.goto('./phones/phones')

    await page.getByRole('button', { name: 'Open the menu of phone 0C:38:3E:00:00:02' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    const modal = page.getByRole('dialog')
    await expect(modal).toContainText('0C:38:3E:00:00:02')
    await modal.getByRole('button', { name: 'Delete' }).click()

    await expect(page.getByText('Phone deleted')).toBeVisible()
    expect(
      mockApi.calls.filter((call) => call.method === 'DELETE').map((call) => call.path),
    ).toEqual([
      `${REST}/physicalextensions/${UNASSIGNED_MAC}`,
      `${TANCREDI}/phones/${UNASSIGNED_MAC}`,
    ])
  })

  test('keeps the phone in Tancredi when the PBX deletion fails', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi).on('DELETE', `${REST}/physicalextensions/:id`, {
      status: 500,
      json: {},
    })
    await page.goto('./phones/phones')

    await page.getByRole('button', { name: 'Open the menu of phone 0C:38:3E:00:00:02' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    const modal = page.getByRole('dialog')
    await modal.getByRole('button', { name: 'Delete' }).click()

    await expect(modal.getByText('Cannot delete phone')).toBeVisible()
    expect(mockApi.callsTo('DELETE', `${TANCREDI}/phones/:mac`)).toHaveLength(0)
  })

  test('runs provisioning on the assigned phones', async ({ page, mockApi }) => {
    mockPhonesApi(mockApi).on('POST', `${REST}/phones/reconfigure`, { status: 200 })
    await page.goto('./phones/phones')
    await expect(page.getByRole('row')).toHaveCount(3)

    await page.getByRole('button', { name: 'Actions' }).click()
    await page.getByRole('menuitem', { name: 'Run provisioning' }).click()

    await expect(page.getByText('Configuration is being applied to 1 phone')).toBeVisible()
    expect(mockApi.callsTo('POST', `${REST}/phones/reconfigure`).map((call) => call.body)).toEqual([
      { extension: '91300' },
    ])
  })

  test('copies the provisioning URL of a phone', async ({ page, mockApi, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    mockPhonesApi(mockApi).on('GET', `${TANCREDI}/phones/:mac`, {
      json: {
        mac: UNASSIGNED_MAC,
        provisioning_url1: null,
        provisioning_url2: 'https://pbx.example.com/provisioning/token/0c383e000002.cfg',
      },
    })
    await page.goto('./phones/phones')

    await page.getByRole('button', { name: 'Open the menu of phone 0C:38:3E:00:00:02' }).click()
    await page.getByRole('menuitem', { name: 'Copy provisioning URL' }).click()

    await expect(page.getByText('Provisioning URL copied')).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      'https://pbx.example.com/provisioning/token/0c383e000002.cfg',
    )
  })

  for (const { who, sections, hint } of [
    {
      who: 'the superadmin',
      sections: null,
      hint: 'Choose Copy provisioning URL from the phone menu and set the URL on the device manually.',
    },
    {
      who: 'an administrator with only the phones section',
      sections: ['phones'],
      hint: 'Ask an administrator to set the provisioning URL on the device.',
    },
  ]) {
    test(`tells ${who} how to provision a phone the redirection service refused`, async ({
      page,
      mockApi,
    }) => {
      if (sections) {
        await page.addInitScript(() => {
          localStorage.setItem(
            'secretkey',
            JSON.stringify({ user: 'operator', hash: 'e2e-secret' }),
          )
        })
        mockPermissions(mockApi, sections, 'operator')
      }
      mockPhonesApi(mockApi)
        .on('POST', `${TANCREDI}/phones`, (request) => ({
          status: 201,
          json: { mac: (request.body as { mac: string }).mac },
        }))
        .on('POST', `${REST}/physicalextensions`, { json: undefined })
        .on('POST', `${REST}/phones/rps/:mac`, { status: 500, json: { status: 'failed' } })
        .on('POST', `${REST}/extensions/:extension/srtp/:enabled`, { status: 200 })
      await page.goto('./phones/phones')

      await page.getByRole('button', { name: 'Add phones' }).click()
      const modal = page.getByRole('dialog')
      await modal.getByRole('textbox', { name: 'MAC addresses' }).fill('001565ABCD02')
      await modal.getByRole('button', { name: 'Next' }).click()
      await modal.getByRole('button', { name: 'Add', exact: true }).click()
      await modal.getByTestId('phone-row-0').getByRole('combobox').nth(0).click()
      await page.getByRole('option', { name: 'Yealink T54' }).click()
      await modal.getByRole('button', { name: 'Add', exact: true }).click()

      await expect(page.getByText('Remote provisioning not configured for 1 phone')).toBeVisible()
      await expect(page.getByText(hint)).toBeVisible()
    })
  }

  test('does not offer the provisioning URL to an administrator with only the phones section', async ({
    page,
    mockApi,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem('secretkey', JSON.stringify({ user: 'operator', hash: 'e2e-secret' }))
    })
    mockPermissions(mockApi, ['phones'], 'operator')
    mockPhonesApi(mockApi)
    await page.goto('./phones/phones')

    await page.getByRole('button', { name: 'Open the menu of phone 0C:38:3E:00:00:02' }).click()
    await expect(page.getByRole('menuitem', { name: 'Run provisioning' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Copy provisioning URL' })).toHaveCount(0)
    expect(mockApi.callsTo('GET', `${TANCREDI}/phones/:mac`)).toEqual([])
  })

  test('shows the phones to a read-only administrator without changing them', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['phones'], 'viewer', ['phones'])
    mockPhonesApi(mockApi)
    mockApi.on('GET', `${TANCREDI}/defaults`, {
      json: { ...DEFAULTS, adminpw: undefined, userpw: undefined },
    })
    await page.goto('./phones/phones')

    await expect(page.getByTestId('read-only-notice')).toContainText('Read-only access')
    await expect(
      page.getByText(
        'Physical phones connected to the PBX, identified by their MAC address, and the users they are assigned to.',
      ),
    ).toBeVisible()
    await expect(page.getByText(/Add and assign devices/)).toHaveCount(0)
    const assigned = page.getByRole('row', { name: /00:15:65:AB:CD:01/ })
    await expect(assigned).toContainText('Yealink T46')
    await expect(assigned).toContainText('Anna Miller')
    await expect(assigned).toContainText('Registered')
    await expect(page.getByText('Admin password of the phones not available')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Add phones' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Actions', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Edit/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Open the menu of phone/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Copy MAC address/ }).first()).toBeVisible()
  })

  test('shows the empty state without actions to a read-only administrator', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['phones'], 'viewer', ['phones'])
    mockPhonesApi(mockApi, { phones: [] })
    mockApi.on('GET', `${TANCREDI}/defaults`, {
      json: { ...DEFAULTS, adminpw: 'admin', userpw: undefined },
    })
    await page.goto('./phones/phones')

    await expect(page.getByText('No phones configured')).toBeVisible()
    await expect(
      page.getByText('Phones added by an administrator will be listed here.'),
    ).toBeVisible()
    await expect(page.getByText('Add a phone to start provisioning devices.')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Add phones' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Change admin password' })).toHaveCount(0)
  })
})
