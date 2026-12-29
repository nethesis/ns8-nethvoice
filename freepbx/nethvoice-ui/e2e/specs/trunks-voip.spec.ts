//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { expect, mockPermissions, REST_V2, test, v2, v2Error } from '../fixtures/mockApi'
import { expectReadableDetails } from '../fixtures/readOnlyDetails'
import {
  AI_AGENT_TRUNK,
  BACKUP_TRUNK,
  GATEWAY_TRUNK,
  IAX_TRUNK,
  mockTrunksApi,
  PROVIDERS,
  VOIP_TRUNK,
  v2Providers,
  v2Trunks,
} from './trunks-data'

test.describe('trunks: VoIP', () => {
  const pageErrors: string[] = []

  test.beforeEach(({ page }) => {
    pageErrors.length = 0
    page.on('pageerror', (error) => pageErrors.push(error.message))
  })

  test.afterEach(() => {
    expect(pageErrors).toEqual([])
  })

  test.beforeEach(async ({ signedIn }) => {
    void signedIn
  })

  test('keeps a long list of VoIP trunks in a table without horizontal scroll at 1440 px', async ({
    page,
    mockApi,
  }) => {
    const trunks = Array.from({ length: 25 }, (_, index) => ({
      ...VOIP_TRUNK,
      trunkid: 100 + index,
      channelid: `TWT-02123456${String(index).padStart(2, '0')}`,
      name: `TWT-02123456${String(index).padStart(2, '0')}`,
      outcid: `02123456${String(index).padStart(2, '0')}`,
      provider: index % 2 ? 'messagenet' : 'twt',
      details: {
        ...VOIP_TRUNK.details,
        sip_server: `sip-${index}.secondary-provider.example.org`,
        codecs: 'alaw,ulaw,g729',
      },
    }))
    mockTrunksApi(mockApi, { trunks, liveState: {} })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('./trunks/voip')

    await expect(page.getByRole('row', { name: /TWT-0212345609/ })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: 'Codecs' })).toBeVisible()

    const overflow = await page.locator('table').evaluate((table) => {
      let scrolled = 0

      for (let element = table.parentElement; element; element = element.parentElement) {
        scrolled = Math.max(scrolled, element.scrollWidth - element.clientWidth)
      }
      return scrolled
    })
    expect(overflow).toBe(0)
  })

  test('wraps a long trunk name inside its cell without horizontal scroll at 1440 px', async ({
    page,
    mockApi,
  }) => {
    const trunks = Array.from({ length: 3 }, (_, index) => ({
      ...VOIP_TRUNK,
      trunkid: 200 + index,
      channelid: `Secondary_provider_trunk_backup_${index}`,
      name: `Secondary_provider_trunk_backup_${index}`,
      outcid: `02987654${String(index).padStart(2, '0')}`,
      details: {
        ...VOIP_TRUNK.details,
        sip_server: `sip-${index}.secondary-provider.example.org`,
        codecs: 'alaw,ulaw,g729',
      },
    }))
    mockTrunksApi(mockApi, { trunks, liveState: {} })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('./trunks/voip')

    await expect(page.getByRole('row', { name: /Secondary_provider_trunk_backup_0/ })).toBeVisible()
    expect('Secondary_provider_trunk_backup_0').toHaveLength(33)

    const overflow = await page.locator('table').evaluate((table) => {
      let scrolled = 0

      for (let element = table.parentElement; element; element = element.parentElement) {
        scrolled = Math.max(scrolled, element.scrollWidth - element.clientWidth)
      }
      return scrolled
    })
    expect(overflow).toBe(0)
  })

  test('keeps a short trunk name on one line at 1440 px', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi, {
      trunks: [
        {
          ...VOIP_TRUNK,
          channelid: 'demo_example',
          name: 'demo_example',
          outcid: '0212345678',
          provider: '',
          details: {
            ...VOIP_TRUNK.details,
            sip_server: 'sip.secondary-provider.example.invalid',
            codecs: 'ulaw,alaw,gsm,g726,g722,g729',
          },
        },
      ],
      liveState: {},
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('./trunks/voip')

    const name = page
      .getByRole('row', { name: /demo_example/ })
      .getByText('demo_example', { exact: true })
      .first()
    await expect(name).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await expect
      .poll(() =>
        name.evaluate(
          (element) =>
            element.getBoundingClientRect().height <=
            parseFloat(getComputedStyle(element).lineHeight),
        ),
      )
      .toBe(true)
    await expect(
      page.getByRole('button', { name: 'Open the menu of demo_example' }),
    ).toBeInViewport()
    expect(
      await page.locator('table').evaluate((table) => {
        let scrolled = 0

        for (let element = table.parentElement; element; element = element.parentElement) {
          scrolled = Math.max(scrolled, element.scrollWidth - element.clientWidth)
        }
        return scrolled
      }),
    ).toBe(0)
  })

  test('keeps the trunks and shows the error above them when a refresh fails', async ({
    page,
    mockApi,
  }) => {
    mockTrunksApi(mockApi)
    await page.clock.install()
    await page.goto('./trunks/voip')
    await expect(page.getByRole('row', { name: /main_trunk/ })).toBeVisible()

    mockApi.on('GET', `${REST_V2}/trunks`, v2Error(500, 'internal_error'))
    await page.clock.runFor(10_000)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

    await expect(page.getByText('Cannot retrieve the VoIP trunks')).toBeVisible()
    await expect(page.getByRole('row', { name: /main_trunk/ })).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Filter VoIP trunks' })).toBeVisible()
  })

  test('shows Updating only when a refresh takes more than half a second', async ({
    page,
    mockApi,
  }) => {
    let release = () => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })

    mockTrunksApi(mockApi)
    await page.clock.install()
    await page.goto('./trunks/voip')
    await expect(page.getByRole('row', { name: /main_trunk/ })).toBeVisible()
    await page.clock.pauseAt(Date.now() + 10_000)

    mockApi.on('GET', `${REST_V2}/trunks`, async () => {
      await released
      return v2Trunks([VOIP_TRUNK, BACKUP_TRUNK, GATEWAY_TRUNK])
    })
    const calls = mockApi.callsTo('GET', `${REST_V2}/trunks`).length
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect
      .poll(() => mockApi.callsTo('GET', `${REST_V2}/trunks`).length)
      .toBeGreaterThan(calls)
    await expect(page.getByText('Updating…')).toHaveCount(0)

    await page.clock.runFor(600)
    await expect(page.getByText('Updating…')).toBeVisible()
    await expect(page.getByRole('row', { name: /main_trunk/ })).toBeVisible()

    release()
  })

  test('lists the VoIP trunks with live status, without the gateway trunks', async ({
    page,
    mockApi,
  }) => {
    mockTrunksApi(mockApi)
    await page.goto('./trunks/voip')

    const rows = page.getByRole('row')
    await expect(rows).toHaveCount(3)

    const main = page.getByRole('row', { name: /main_trunk/ })
    await expect(main).toContainText('TWT')
    await expect(main).toContainText('0212345670')
    await expect(main).toContainText('G.729')
    await expect(main).toContainText('Online')
    await expect(main).toContainText('Registered')

    const backup = page.getByRole('row', { name: /backup_trunk/ })
    await expect(backup).toContainText('sip.backup.example.org')
    await expect(backup).toContainText('G.711 A-law, G.711 μ-law')
    await expect(backup).toContainText('Offline')
    await expect(backup).toContainText('Rejected')

    await expect(page.getByText('Patton_0b1cdd_isdn_0')).toHaveCount(0)
    expect(JSON.stringify(await page.content())).not.toContain('invented-secret')

    const call = mockApi.callsTo('GET', `${REST_V2}/live/trunks`)[0]
    expect(call).toBeDefined()
  })

  test('keeps each codec on one line', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi, {
      trunks: [
        VOIP_TRUNK,
        {
          ...BACKUP_TRUNK,
          details: {
            ...BACKUP_TRUNK.details,
            sip_server: 'sip.long-provider-name.example.org',
            codecs: 'ulaw,alaw,gsm,g726,g722,g729',
          },
        },
      ],
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('./trunks/voip')

    const codecs = page.getByRole('row', { name: /backup_trunk/ }).getByTestId('codecs')
    await expect(codecs).toHaveText('G.711 μ-law, G.711 A-law, GSM, G.726, G.722, G.729')
    const lines = await codecs
      .locator('span')
      .evaluateAll((items) => items.map((item) => item.getClientRects().length))
    expect(lines).toEqual([1, 1, 1, 1, 1, 1])
  })

  test('filters the trunks', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    await page.goto('./trunks/voip')

    await page.getByRole('textbox', { name: 'Filter VoIP trunks' }).fill('backup')
    await expect(page.getByRole('row')).toHaveCount(2)
    await expect(page.getByRole('row', { name: /backup_trunk/ })).toBeVisible()

    await page.getByRole('textbox', { name: 'Filter VoIP trunks' }).fill('nothing')
    await expect(page.getByText('No VoIP trunks found')).toBeVisible()
    await expect(page.getByText('Try different or fewer words.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Clear filter' })).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Reset filters' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Clear filter' }).last().click()
    await expect(page.getByRole('row')).toHaveCount(3)
  })

  test('shows the empty state', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi, { trunks: [], gateways: [], liveState: {} })
    await page.goto('./trunks/voip')

    await expect(page.getByText('No VoIP trunks configured')).toBeVisible()
    await expect(
      page.getByText('Create VoIP trunks to handle inbound and outbound calls over IP networks.'),
    ).toBeVisible()
    await expect(
      page.getByText('Set up provider connections and parameters required for call routing.'),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create VoIP trunk' })).toHaveCount(1)
  })

  test('shows a load error and retries', async ({ page, mockApi }) => {
    let failing = true
    mockTrunksApi(mockApi)
    mockApi.on('GET', `${REST_V2}/trunks`, () =>
      failing ? v2Error(500, 'internal_error') : v2Trunks([VOIP_TRUNK]),
    )
    await page.goto('./trunks/voip')

    await expect(page.getByText('Cannot retrieve the VoIP trunks')).toBeVisible()
    failing = false
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(page.getByRole('row', { name: /main_trunk/ })).toBeVisible()
  })

  test('shows the live status to an administrator with only the trunks section', async ({
    page,
    mockApi,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem('secretkey', JSON.stringify({ user: 'operator', hash: 'e2e-secret' }))
    })
    mockPermissions(mockApi, ['trunks'], 'operator')
    mockTrunksApi(mockApi)
    await page.goto('./trunks/voip')

    const main = page.getByRole('row', { name: /main_trunk/ })
    await expect(main).toContainText('Online')
    await expect(main).toContainText('Registered')
    await expect(page.getByRole('row', { name: /backup_trunk/ })).toContainText('Rejected')
    await expect(page.getByText('Live data not available')).toHaveCount(0)
    await expect(page.getByText('Cannot retrieve the live status of the trunks')).toHaveCount(0)
  })

  test('keeps the list when the live status is not available', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    mockApi.on(
      'GET',
      `${REST_V2}/live/trunks`,
      v2Error(502, 'bad_gateway', [], 'the CTI server answered with an error'),
    )
    await page.goto('./trunks/voip')

    await expect(page.getByText('Cannot retrieve the live status of the trunks')).toBeVisible()
    await expect(page.getByRole('row', { name: /main_trunk/ })).toContainText('Unknown')
  })

  test('validates the new trunk before calling the API', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    await page.goto('./trunks/voip')

    await page.getByRole('button', { name: 'Create VoIP trunk' }).click()
    await page.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(page.getByText('Choose a provider', { exact: true }).last()).toBeVisible()
    await expect(page.getByText('Enter a name for the trunk')).toBeVisible()
    await expect(page.getByText('Enter the phone number')).toBeVisible()
    await expect(page.getByText('Enter the username')).toBeVisible()
    await expect(page.getByText('Enter the password')).toBeVisible()

    await page.getByRole('textbox', { name: 'Trunk name' }).fill('Main trunk')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(page.getByText('Use only letters, digits, dot, dash and underscore')).toBeVisible()

    await page.getByRole('textbox', { name: 'Trunk name' }).fill('MAIN_TRUNK')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(page.getByText('Another trunk already uses this name')).toBeVisible()

    expect(mockApi.callsTo('POST', `${REST_V2}/trunks`)).toHaveLength(0)
  })

  test('clears the error of a field as soon as it changes', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    await page.goto('./trunks/voip')

    await page.getByRole('button', { name: 'Create VoIP trunk' }).click()
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(page.getByText('Enter a name for the trunk')).toBeVisible()
    await expect(page.getByText('Enter the phone number')).toBeVisible()

    await page.getByRole('combobox', { name: 'Provider' }).click()
    await page.getByRole('option', { name: 'MessageNet' }).click()
    await expect(page.getByText('Choose a provider', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: 'Trunk name' })).toHaveValue('MessageNet')
    await expect(page.getByText('Enter a name for the trunk')).toHaveCount(0)
    await expect(page.getByText('Filled in from the provider and the phone number.')).toBeVisible()

    await page.getByRole('textbox', { name: 'Phone number' }).fill('021234567')
    await expect(page.getByText('Enter the phone number')).toHaveCount(0)
    await page.getByLabel('Password').fill('invented-password')
    await expect(page.getByText('Enter the password', { exact: true })).toHaveCount(0)
    await expect(page.getByText('Enter the username', { exact: true })).toBeVisible()
  })

  test('restores the suggested trunk name when the field is left empty', async ({
    page,
    mockApi,
  }) => {
    mockTrunksApi(mockApi)
    await page.goto('./trunks/voip')

    await page.getByRole('button', { name: 'Create VoIP trunk' }).click()
    const name = page.getByRole('textbox', { name: 'Trunk name' })
    await page.getByRole('combobox', { name: 'Provider' }).click()
    await page.getByRole('option', { name: 'MessageNet' }).click()
    await page.getByRole('textbox', { name: 'Phone number' }).fill('021234567')
    await expect(name).toHaveValue('MessageNet-021234567')

    await name.fill('')
    await expect(name).toHaveValue('')
    await name.blur()
    await expect(name).toHaveValue('MessageNet-021234567')

    await name.fill('')
    await page.getByRole('textbox', { name: 'Phone number' }).fill('029876543')
    await expect(name).toHaveValue('MessageNet-029876543')

    await name.fill('office_trunk')
    await name.blur()
    await page.getByRole('textbox', { name: 'Phone number' }).fill('021234567')
    await expect(name).toHaveValue('office_trunk')
  })

  test('keeps the trunk name label when the provider uses it as username', async ({
    page,
    mockApi,
  }) => {
    mockTrunksApi(mockApi)
    await page.goto('./trunks/voip')

    await page.getByRole('button', { name: 'Create VoIP trunk' }).click()
    await page.getByRole('combobox', { name: 'Provider' }).click()
    await page.getByRole('option', { name: 'ElevenLabs' }).click()

    await expect(page.getByRole('textbox', { name: 'Trunk name' })).toBeVisible()
    await expect(page.getByText('Also used as the username of the trunk.')).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Username' })).toHaveCount(0)
  })

  test('creates a VoIP trunk', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    mockApi.on('POST', `${REST_V2}/trunks`, v2({ id: 9 }, 201))
    await page.goto('./trunks/voip')

    await page.getByRole('button', { name: 'Create VoIP trunk' }).click()
    await page.getByRole('combobox', { name: 'Provider' }).click()
    await page.getByRole('option', { name: 'MessageNet' }).click()
    await page.getByRole('textbox', { name: 'Trunk name' }).fill('office_trunk')
    await page.getByRole('textbox', { name: 'Phone number' }).fill('+390212345679')
    await page.getByRole('textbox', { name: 'Username' }).fill('office_user')
    await page.getByLabel('Password').fill('Secret,1234')
    await page.getByRole('combobox', { name: 'Allowed codecs' }).click()
    await page.getByRole('option', { name: 'G.729' }).click()
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(page.getByText('VoIP trunk office_trunk has been created.')).toBeVisible()
    expect(mockApi.callsTo('POST', `${REST_V2}/trunks`)[0].body).toEqual({
      provider: 'messagenet',
      name: 'office_trunk',
      username: 'office_user',
      password: 'Secret,1234',
      phone_number: '+390212345679',
      codecs: ['g729'],
      force_codecs: false,
    })
  })

  test('creates, edits and deletes a VoIP trunk while the CTI server is not reachable', async ({
    page,
    mockApi,
  }) => {
    const livePath = `${REST_V2}/live/trunks`
    mockTrunksApi(mockApi)
    mockApi
      .on(
        'GET',
        livePath,
        v2Error(503, 'service_unavailable', [], 'the CTI server is not reachable'),
      )
      .on('POST', `${REST_V2}/trunks`, v2({ id: 9 }, 201))
      .on('PATCH', `${REST_V2}/trunks/:id`, v2())
      .on('DELETE', `${REST_V2}/trunks/:id`, v2())
    await page.goto('./trunks/voip')
    await expect(page.getByText('Cannot retrieve the live status of the trunks')).toBeVisible()

    await page.getByRole('button', { name: 'Create VoIP trunk' }).click()
    await page.getByRole('combobox', { name: 'Provider' }).click()
    await page.getByRole('option', { name: 'MessageNet' }).click()
    await page.getByRole('textbox', { name: 'Trunk name' }).fill('office_trunk')
    await page.getByRole('textbox', { name: 'Phone number' }).fill('+390212345679')
    await page.getByRole('textbox', { name: 'Username' }).fill('office_user')
    await page.getByLabel('Password').fill('Secret,1234')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(page.getByText('VoIP trunk office_trunk has been created.')).toBeVisible()
    await expect.poll(() => mockApi.callsTo('GET', livePath).length).toBeGreaterThan(1)
    const afterCreate = mockApi.callsTo('GET', livePath).length

    await page
      .getByRole('row', { name: /main_trunk/ })
      .getByRole('button', { name: /Edit/ })
      .click()
    await page.getByRole('textbox', { name: 'Phone number' }).fill('0212345699')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('VoIP trunk main_trunk has been updated.')).toBeVisible()
    await expect.poll(() => mockApi.callsTo('GET', livePath).length).toBeGreaterThan(afterCreate)
    const afterEdit = mockApi.callsTo('GET', livePath).length

    await page.getByRole('button', { name: 'Open the menu of backup_trunk' }).click()
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
    await page.getByTestId('delete-confirmation-input').fill('backup_trunk')
    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(page.getByText('VoIP trunk backup_trunk has been deleted.')).toBeVisible()
    await expect.poll(() => mockApi.callsTo('GET', livePath).length).toBeGreaterThan(afterEdit)
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)))
  })

  test('shows the error of a failed creation inside the drawer', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    mockApi.on('POST', `${REST_V2}/trunks`, v2Error(500, 'internal_error'))
    await page.goto('./trunks/voip')

    await page.getByRole('button', { name: 'Create VoIP trunk' }).click()
    await page.getByRole('combobox', { name: 'Provider' }).click()
    await page.getByRole('option', { name: 'TWT' }).click()
    await page.getByRole('textbox', { name: 'Trunk name' }).fill('office_trunk')
    await page.getByRole('textbox', { name: 'Phone number' }).fill('0212345679')
    await page.getByRole('textbox', { name: 'Username' }).fill('office_user')
    await page.getByLabel('Password').fill('Secret,1234')
    await page.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(page.getByText('Cannot create the trunk')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Create VoIP trunk' })).toBeVisible()
  })

  test('shows the reason sent by the API when the creation is refused', async ({
    page,
    mockApi,
  }) => {
    mockTrunksApi(mockApi)
    mockApi.on('POST', `${REST_V2}/trunks`, v2Error(400, 'bad_request', [], 'invalid request body'))
    await page.goto('./trunks/voip')

    await page.getByRole('button', { name: 'Create VoIP trunk' }).click()
    await page.getByRole('combobox', { name: 'Provider' }).click()
    await page.getByRole('option', { name: 'TWT' }).click()
    await page.getByRole('textbox', { name: 'Trunk name' }).fill('office_trunk')
    await page.getByRole('textbox', { name: 'Phone number' }).fill('0212345679')
    await page.getByRole('textbox', { name: 'Username' }).fill('office_user')
    await page.getByLabel('Password').fill('Secret,1234')
    await page.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(page.getByText('Cannot create the trunk')).toBeVisible()
    await expect(page.getByText('invalid request body')).toBeVisible()
  })

  test('edits a trunk sending only what changed', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    mockApi.on('PATCH', `${REST_V2}/trunks/:id`, v2())
    await page.goto('./trunks/voip')

    await page
      .getByRole('row', { name: /main_trunk/ })
      .getByRole('button', { name: /Edit/ })
      .click()
    await expect(page.getByRole('textbox', { name: 'Trunk name' })).toBeDisabled()
    await expect(page.getByRole('textbox', { name: 'Provider' })).toHaveValue('TWT')
    await expect(page.getByRole('textbox', { name: 'Username' })).toHaveValue('account_98765')

    await page.getByRole('textbox', { name: 'Phone number' }).fill('0212345699')
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('VoIP trunk main_trunk has been updated.')).toBeVisible()
    const [call] = mockApi.callsTo('PATCH', `${REST_V2}/trunks/:id`)
    expect(call.path).toBe(`${REST_V2}/trunks/2`)
    expect(call.body).toEqual({ username: 'account_98765', phone_number: '0212345699' })
  })

  test('changes the password and stops forcing the codecs', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    mockApi.on('PATCH', `${REST_V2}/trunks/:id`, v2())
    await page.goto('./trunks/voip')

    await page
      .getByRole('row', { name: /main_trunk/ })
      .getByRole('button', { name: /Edit/ })
      .click()
    const forceCodec = page.getByRole('group', { name: 'Force codec' }).getByRole('checkbox')
    await expect(forceCodec).toBeChecked()
    await expect(
      page.getByRole('button', { name: 'About Force codec' }).locator('svg'),
    ).toHaveAttribute('data-icon', 'circle-info')
    await page.getByLabel('Password').fill('New,5678')
    await forceCodec.dispatchEvent('click')
    await expect(forceCodec).not.toBeChecked()
    await expect(
      page.getByText(
        'The provider codecs are added too: G.711 μ-law, G.711 A-law. Enable Force codec to use only the chosen ones.',
      ),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('VoIP trunk main_trunk has been updated.')).toBeVisible()
    expect(mockApi.callsTo('PATCH', `${REST_V2}/trunks/:id`)[0].body).toEqual({
      password: 'New,5678',
      codecs: ['g729'],
      force_codecs: false,
    })
  })

  test('shows the saved codecs when the trunk is opened again during the refresh', async ({
    page,
    mockApi,
  }) => {
    mockTrunksApi(mockApi)
    let saved = false
    let release = () => undefined as void
    const refreshed = new Promise<void>((resolve) => {
      release = resolve
    })
    mockApi.on('PATCH', `${REST_V2}/trunks/:id`, () => {
      saved = true
      return v2()
    })
    mockApi.on('GET', `${REST_V2}/trunks`, async () => {
      if (!saved) {
        return v2Trunks([VOIP_TRUNK, BACKUP_TRUNK, GATEWAY_TRUNK])
      }
      await refreshed
      return v2Trunks([
        { ...VOIP_TRUNK, details: { ...VOIP_TRUNK.details, codecs: 'g729,alaw' } },
        BACKUP_TRUNK,
        GATEWAY_TRUNK,
      ])
    })
    await page.goto('./trunks/voip')

    const edit = () =>
      page
        .getByRole('row', { name: /main_trunk/ })
        .getByRole('button', { name: /Edit/ })
        .click()
    await edit()
    await page.getByRole('combobox', { name: 'Allowed codecs' }).click()
    await page.getByRole('option', { name: 'G.711 A-law' }).click()
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('VoIP trunk main_trunk has been updated.')).toBeVisible()

    await edit()
    const drawer = page.getByRole('dialog', { name: 'Edit VoIP trunk' })
    await expect(drawer.getByRole('button', { name: /G\.729/ })).toBeVisible()
    release()
    await expect(drawer.getByRole('button', { name: /G\.711 A-law/ })).toBeVisible()
    await page.getByRole('combobox', { name: 'Allowed codecs' }).click()
    await expect(page.getByRole('option', { name: 'G.711 A-law' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await page.keyboard.press('Escape')
    await drawer.getByRole('button', { name: 'Cancel' }).click()
    await expect(drawer).toBeHidden()
    expect(mockApi.callsTo('PATCH', `${REST_V2}/trunks/:id`)).toHaveLength(1)
  })

  test('keeps the codecs forced when they change', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    mockApi.on('PATCH', `${REST_V2}/trunks/:id`, v2())
    await page.goto('./trunks/voip')

    await page
      .getByRole('row', { name: /main_trunk/ })
      .getByRole('button', { name: /Edit/ })
      .click()
    await page.getByRole('combobox', { name: 'Allowed codecs' }).click()
    await page.getByRole('option', { name: 'G.711 A-law' }).click()
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('VoIP trunk main_trunk has been updated.')).toBeVisible()
    expect(mockApi.callsTo('PATCH', `${REST_V2}/trunks/:id`)[0].body).toEqual({
      codecs: ['g729', 'alaw'],
      force_codecs: true,
    })
  })

  test('recognizes the provider of an old trunk by its SIP server', async ({ page, mockApi }) => {
    const legacyTrunk = {
      ...VOIP_TRUNK,
      trunkid: 9,
      channelid: 'legacy_trunk',
      name: 'legacy_trunk',
      provider: '',
      details: { ...VOIP_TRUNK.details, sip_server: 'sip.messagenet.it', codecs: 'g729' },
    }
    mockTrunksApi(mockApi, { trunks: [legacyTrunk] })
      .on(
        'GET',
        `${REST_V2}/providers`,
        v2Providers(
          PROVIDERS.map((provider) =>
            provider.provider === 'messagenet'
              ? { ...provider, sip_server: 'sip.messagenet.it' }
              : { ...provider, sip_server: `sip.${provider.provider}.example.org` },
          ),
        ),
      )
      .on('PATCH', `${REST_V2}/trunks/:id`, v2())
    await page.goto('./trunks/voip')

    const row = page.getByRole('row', { name: /legacy_trunk/ })
    await expect(row).toContainText('MessageNet')
    await expect(row).not.toContainText('sip.messagenet.it')
    await row.getByRole('button', { name: /Edit/ }).click()

    await expect(
      page.getByRole('group', { name: 'Force codec' }).getByRole('checkbox'),
    ).toBeChecked()
    await page.getByRole('combobox', { name: 'Allowed codecs' }).click()
    await page.getByRole('option', { name: 'G.711 A-law' }).click()
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByText('VoIP trunk legacy_trunk has been updated.')).toBeVisible()
    expect(mockApi.callsTo('PATCH', `${REST_V2}/trunks/:id`)[0].body).toEqual({
      codecs: ['g729', 'alaw'],
      force_codecs: true,
    })
  })

  test('names the force codec toggle and its information button', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    await page.goto('./trunks/voip')

    await page.getByRole('button', { name: 'Create VoIP trunk' }).click()
    await expect(page.getByRole('group', { name: 'Force codec' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'About Force codec' })).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Provider' })).toBeFocused()
    await expect(page.getByRole('textbox', { name: 'Trunk name' })).toHaveAttribute(
      'placeholder',
      'e.g. TWT-0212345678',
    )
    await expect(page.getByRole('textbox', { name: 'Phone number' })).toHaveAttribute(
      'placeholder',
      'e.g. +39 02 1234567',
    )
  })

  test('closes the edit drawer without calling the API when nothing changed', async ({
    page,
    mockApi,
  }) => {
    mockTrunksApi(mockApi)
    await page.goto('./trunks/voip')

    await page
      .getByRole('row', { name: /main_trunk/ })
      .getByRole('button', { name: /Edit/ })
      .click()
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByRole('heading', { name: 'Edit VoIP trunk' })).toBeHidden()
    expect(mockApi.callsTo('PATCH', `${REST_V2}/trunks/:id`)).toHaveLength(0)
  })

  test('deletes a trunk', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    mockApi.on('DELETE', `${REST_V2}/trunks/:id`, v2())
    await page.goto('./trunks/voip')

    await page.getByRole('button', { name: 'Open the menu of backup_trunk' }).click()
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
    await expect(
      page.getByText(
        'VoIP trunk backup_trunk will be permanently deleted. It will also be removed from the outbound routes.',
      ),
    ).toBeVisible()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('Some outbound routes will have no trunk')).toBeVisible()
    await expect(
      dialog.getByText(
        'These outbound routes use only this trunk and will no longer be able to make calls: Cellphone.',
      ),
    ).toBeVisible()
    await expect(
      dialog.getByText(
        'The trunk will be removed from these outbound routes, which will keep using their other trunks: National.',
      ),
    ).toBeVisible()
    await page.getByRole('textbox', { name: "Type 'backup_trunk' to confirm" }).fill('backup_trunk')
    await page.getByRole('button', { name: 'Delete', exact: true }).click()

    await expect(page.getByText('VoIP trunk backup_trunk has been deleted.')).toBeVisible()
    expect(mockApi.callsTo('DELETE', `${REST_V2}/trunks/:id`)[0].path).toBe(`${REST_V2}/trunks/3`)
  })

  test('shows the error of a failed deletion inside the modal', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    mockApi.on('DELETE', `${REST_V2}/trunks/:id`, v2Error(500, 'internal_error'))
    await page.goto('./trunks/voip')

    await page.getByRole('button', { name: 'Open the menu of backup_trunk' }).click()
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
    await page.getByTestId('delete-confirmation-input').fill('backup_trunk')
    await page.getByRole('button', { name: 'Delete', exact: true }).click()

    await expect(page.getByText('Cannot delete the trunk')).toBeVisible()
    await expect(
      page.getByText('The server could not complete the request (error 500). Try again later.'),
    ).toBeVisible()
  })
})

test.describe('trunks: VoIP, special cases', () => {
  test.beforeEach(async ({ signedIn }) => {
    void signedIn
  })

  test('shows the voice agents and the other technologies as read only', async ({
    page,
    mockApi,
  }) => {
    mockTrunksApi(mockApi, {
      trunks: [VOIP_TRUNK, AI_AGENT_TRUNK, IAX_TRUNK],
      gateways: [],
    })
    await page.goto('./trunks/voip')

    const agents = page.getByRole('row', { name: /VoiceAgentTrunk_2/ })
    await expect(agents.getByRole('gridcell').nth(1)).toContainText('Voice agents')
    await expect(agents).toContainText('Read-only')
    await expect(agents.getByRole('button', { name: /Edit/ })).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: 'Open the menu of VoiceAgentTrunk_2' }),
    ).toHaveCount(0)

    const iax = page.getByRole('row', { name: /legacy_iax/ })
    await expect(iax).toContainText('IAX2')
    await expect(iax).toContainText('Disabled')
    await expect(iax).not.toContainText('Unmonitored')
    await expect(iax).toContainText('Read-only')
  })

  test('lists the trunks when the gateways cannot be loaded', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    mockApi.on('GET', `${REST_V2}/gateways`, v2Error(500, 'internal_error'))
    await page.goto('./trunks/voip')

    await expect(
      page.getByText('Cannot retrieve the gateways, so their trunks may be listed here too'),
    ).toBeVisible()
    await expect(page.getByRole('row', { name: /main_trunk/ })).toBeVisible()
    await expect(page.getByText(GATEWAY_TRUNK.name)).toHaveCount(0)
  })

  test('finds the codecs by the label shown in the list', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    await page.goto('./trunks/voip')

    await page.getByRole('textbox', { name: 'Filter VoIP trunks' }).fill('g.729')
    await expect(page.getByRole('row', { name: /main_trunk/ })).toBeVisible()
    await expect(page.getByRole('row', { name: new RegExp(BACKUP_TRUNK.name) })).toHaveCount(0)
  })

  test('cleans the phone number and checks name and password', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    mockApi.on('POST', `${REST_V2}/trunks`, v2({ id: 9 }, 201))
    await page.goto('./trunks/voip')

    await page.getByRole('button', { name: 'Create VoIP trunk' }).click()
    await page.getByRole('combobox', { name: 'Provider' }).click()
    await page.getByRole('option', { name: 'TWT' }).click()
    const name = page.getByRole('textbox', { name: 'Trunk name' })
    await name.fill('a'.repeat(60))
    await expect(name).toHaveValue('a'.repeat(50))
    await name.fill('office_trunk')
    await page.getByRole('textbox', { name: 'Phone number' }).fill('+39 02-123.4567')
    await page.getByRole('textbox', { name: 'Username' }).fill('office_user')
    await page.getByLabel('Password').fill('   ')
    await page.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(page.getByText('The password cannot contain only spaces')).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Phone number' })).toHaveValue('+39021234567')
    await page.getByLabel('Password').fill('Secret,1234')
    await page.getByRole('button', { name: 'Create', exact: true }).click()

    await expect(page.getByText('VoIP trunk office_trunk has been created.')).toBeVisible()
    expect(mockApi.callsTo('POST', `${REST_V2}/trunks`)[0].body).toMatchObject({
      phone_number: '+39021234567',
    })
  })

  test('does not close while saving and asks before losing changes', async ({ page, mockApi }) => {
    let release: () => void = () => {}
    const pending = new Promise<void>((resolve) => (release = resolve))
    mockTrunksApi(mockApi)
    const warnings: string[] = []
    page.on('console', (message) => {
      if (message.type() === 'warning') warnings.push(message.text())
    })
    mockApi.on('PATCH', `${REST_V2}/trunks/:id`, async () => {
      await pending
      return v2()
    })
    await page.goto('./trunks/voip')

    await page
      .getByRole('row', { name: /main_trunk/ })
      .getByRole('button', { name: /Edit/ })
      .click()
    const heading = page.getByRole('heading', { name: 'Edit VoIP trunk' })
    await page.getByRole('textbox', { name: 'Phone number' }).fill('0212345699')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Keep editing' }).click()
    await expect(heading).toBeVisible()

    await page.getByRole('button', { name: 'Save' }).click()
    await page.keyboard.press('Escape')
    await expect(heading).toBeVisible()
    release()
    await expect(page.getByText('VoIP trunk main_trunk has been updated.')).toBeVisible()
    await expect(heading).toBeHidden()
    expect(warnings.filter((text) => text.includes('FocusTrap'))).toEqual([])
  })

  test('reaches the tabs with the keyboard', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    await page.goto('./trunks/voip')

    const physicalTab = page.getByRole('button', { name: 'Physical', exact: true })
    await physicalTab.focus()
    await expect(physicalTab).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/trunks\/physical$/)
  })
})

test.describe('trunks: VoIP, read-only access', () => {
  test.beforeEach(({ signedIn, mockApi }) => {
    void signedIn
    mockPermissions(mockApi, ['trunks'], 'viewer', ['trunks'])
  })

  test('shows the trunks and their details without changing them', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi)
    await page.goto('./trunks/voip')

    await expect(page.getByTestId('read-only-notice')).toContainText('Read-only access')
    const main = page.getByRole('row', { name: /main_trunk/ })
    await expect(main).toContainText('Online')
    await expect(page.getByRole('button', { name: 'Create VoIP trunk' })).toHaveCount(0)
    await expect(main.getByRole('button', { name: /^Edit/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Open the menu of/ })).toHaveCount(0)

    await main.getByRole('button', { name: 'Details main_trunk' }).click()
    const drawer = page.getByRole('dialog', { name: 'Details of main_trunk' })
    await expect(drawer.getByRole('textbox', { name: 'Username' })).toHaveValue('account_98765')
    await expect(drawer.getByRole('textbox', { name: 'Phone number' })).not.toBeEditable()
    await expect(drawer.getByRole('textbox', { name: 'Username' })).not.toBeEditable()
    await expect(drawer.getByRole('textbox', { name: 'Allowed codecs' })).not.toBeEditable()
    await expect(drawer.getByRole('textbox', { name: 'Trunk name' })).toHaveValue('main_trunk')
    await expect(drawer.getByRole('combobox', { name: 'Allowed codecs' })).toHaveCount(0)
    await expect(drawer.getByRole('button', { name: /^Remove/ })).toHaveCount(0)
    await expect(drawer.getByText('Enter the username given by the provider.')).toHaveCount(0)
    await expect(
      drawer.getByText('The provider of an existing trunk cannot be changed.'),
    ).toHaveCount(0)
    const forceCodec = drawer.getByRole('textbox', { name: 'Force codec' })
    await expect(forceCodec).toHaveValue(/^(Enabled|Disabled)$/)
    const about = drawer.getByRole('button', { name: 'About Force codec' })
    await forceCodec.focus()
    await page.keyboard.press('Shift+Tab')
    await expect(about).toBeFocused()
    await expectReadableDetails(page, drawer)
    await expect(drawer.getByLabel('Password', { exact: true })).toHaveCount(0)
    await expect(drawer.getByRole('button', { name: 'Save' })).toHaveCount(0)
    await expect(drawer.getByRole('button', { name: 'Cancel' })).toHaveCount(0)
    await drawer.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(drawer).toBeHidden()
    expect(mockApi.callsTo('PATCH', `${REST_V2}/trunks/:id`)).toHaveLength(0)
  })

  test('shows the empty state without the create button', async ({ page, mockApi }) => {
    mockTrunksApi(mockApi, { trunks: [], gateways: [], liveState: {} })
    await page.goto('./trunks/voip')

    await expect(page.getByText('No VoIP trunks configured')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create VoIP trunk' })).toHaveCount(0)
  })

  test('keeps the trunks editable for an administrator who can write them', async ({
    page,
    mockApi,
  }) => {
    mockPermissions(mockApi, ['trunks'], 'operator')
    mockTrunksApi(mockApi)
    await page.goto('./trunks/voip')

    await expect(page.getByTestId('read-only-notice')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Create VoIP trunk' })).toBeVisible()
    await expect(
      page.getByRole('row', { name: /main_trunk/ }).getByRole('button', { name: /^Edit/ }),
    ).toBeVisible()
  })
})
