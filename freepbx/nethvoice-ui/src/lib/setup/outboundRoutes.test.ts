//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/errors'
import { apiV2 } from '@/lib/api/v2'
import { parseOutboundRoutes } from '@/lib/routes/outbound'
import type { Trunk } from '@/lib/trunks/trunks'
import { replaceSetupOutboundRoutes, syncSetupOutboundRoutes } from './outboundRoutes'

const mocks = vi.hoisted(() => ({
  getOutboundRoutes: vi.fn(),
  getOutboundRouteDefaults: vi.fn(),
  getTrunks: vi.fn(),
  getPbxLanguages: vi.fn(),
}))

vi.mock('@/lib/routes/outbound', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/routes/outbound')>()),
  getOutboundRoutes: mocks.getOutboundRoutes,
  getOutboundRouteDefaults: mocks.getOutboundRouteDefaults,
}))

vi.mock('@/lib/trunks/trunks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/trunks/trunks')>()),
  getTrunks: mocks.getTrunks,
}))

vi.mock('@/lib/settings/system', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/settings/system')>()),
  getPbxLanguages: mocks.getPbxLanguages,
}))

const toTrunk = (id: number, name: string, values: Partial<Trunk> = {}): Trunk => ({
  id,
  name,
  technology: 'pjsip',
  phoneNumber: '',
  username: '',
  provider: '',
  sipServer: '',
  codecs: [],
  disabled: false,
  context: '',
  ...values,
})

const AGENT = toTrunk(1, 'VoiceAgentTrunk_2', { provider: 'satellite-agent' })
const TWT = toTrunk(2, 'TWT-0212345678')
const VODAFONE = toTrunk(5, 'Vodafone-0698765432')
const GATEWAY = toTrunk(6, 'Patton_0b1cdd_isdn_0')

const DEFAULTS = {
  locales: ['en', 'it'],
  routeNamesByLocale: {
    en: ['national_en', 'cellphone_en'],
    it: ['national_it', 'cellphone_it'],
  },
  trunks: [],
}

const routesExistError = () =>
  new ApiError({
    status: 409,
    method: 'POST',
    url: '/outbound-routes/defaults',
    body: { code: 409, message: 'routes exist', data: { type: 'routes_already_exist' } },
  })

const routesModifiedError = () =>
  new ApiError({
    status: 409,
    method: 'PUT',
    url: '/outbound-routes/defaults',
    body: { code: 409, message: 'modified', data: { type: 'routes_modified' } },
  })

const envelope = (data: unknown) => ({ data: { code: 200, message: 'ok', data } })

const ITALIAN_ROUTES = [
  { id: 1, name: 'national_it', trunks: [{ id: 2, name: 'TWT-0212345678' }] },
  { id: 2, name: 'cellphone_it', trunks: [{ id: 5, name: 'Vodafone-0698765432' }] },
]

describe('syncSetupOutboundRoutes', () => {
  let post: ReturnType<typeof vi.spyOn>
  let put: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    mocks.getTrunks.mockResolvedValue([VODAFONE, AGENT, GATEWAY, TWT])
    mocks.getOutboundRouteDefaults.mockResolvedValue(DEFAULTS)
    mocks.getPbxLanguages.mockResolvedValue({ languages: ['it'], defaultLanguage: 'it' })
    post = vi.spyOn(apiV2, 'POST').mockResolvedValue({} as never)
    put = vi.spyOn(apiV2, 'PUT').mockResolvedValue({} as never)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('should create the default routes of the country with the VoIP trunks', async () => {
    mocks.getOutboundRoutes.mockResolvedValue([])

    await syncSetupOutboundRoutes({ cachedCountry: 'it' })

    expect(post).toHaveBeenCalledWith('/outbound-routes/defaults', {
      body: { locale: 'it', trunk_ids: [TWT.id, VODAFONE.id] },
    })
    expect(put).not.toHaveBeenCalled()
  })

  it('should create the default routes without trunks when there are no VoIP trunks', async () => {
    mocks.getOutboundRoutes.mockResolvedValue([])
    mocks.getTrunks.mockResolvedValue([AGENT, GATEWAY])

    await syncSetupOutboundRoutes({ cachedCountry: 'en' })

    expect(post).toHaveBeenCalledWith('/outbound-routes/defaults', {
      body: { locale: 'en', trunk_ids: [] },
    })
  })

  it('should take the country from the time zone or the PBX language', async () => {
    mocks.getOutboundRoutes.mockResolvedValue([])

    await syncSetupOutboundRoutes({ cachedCountry: '', timeZone: 'Europe/London' })
    expect(post).toHaveBeenLastCalledWith('/outbound-routes/defaults', {
      body: { locale: 'en', trunk_ids: [TWT.id, VODAFONE.id] },
    })
    expect(mocks.getPbxLanguages).not.toHaveBeenCalled()

    await syncSetupOutboundRoutes({ cachedCountry: '', timeZone: 'Asia/Tokyo' })
    expect(post).toHaveBeenLastCalledWith('/outbound-routes/defaults', {
      body: { locale: 'it', trunk_ids: [TWT.id, VODAFONE.id] },
    })
  })

  it('should not create routes for a country without templates', async () => {
    mocks.getOutboundRoutes.mockResolvedValue([])
    mocks.getPbxLanguages.mockResolvedValue({ languages: [], defaultLanguage: '' })

    await syncSetupOutboundRoutes({ cachedCountry: 'fr' })

    expect(post).not.toHaveBeenCalled()
  })

  it('should add only the new VoIP trunks to the existing default routes', async () => {
    mocks.getOutboundRoutes.mockResolvedValue(
      parseOutboundRoutes([
        { id: 1, name: 'national_it', trunks: [{ id: 2, name: 'TWT-0212345678' }] },
        { id: 2, name: 'cellphone_it', trunks: [] },
        { id: 9, name: 'Emergency calls', trunks: [] },
      ]),
    )

    await syncSetupOutboundRoutes({ cachedCountry: 'it' })

    expect(post).not.toHaveBeenCalled()
    expect(put.mock.calls).toEqual([
      [
        '/outbound-routes/{id}/trunks',
        { params: { path: { id: 1 } }, body: { trunk_ids: [TWT.id, VODAFONE.id] } },
      ],
      [
        '/outbound-routes/{id}/trunks',
        { params: { path: { id: 2 } }, body: { trunk_ids: [VODAFONE.id] } },
      ],
    ])
  })

  it('should not add again the VoIP trunks that the administrator removed from every route', async () => {
    mocks.getOutboundRoutes.mockResolvedValue(
      parseOutboundRoutes([
        { id: 1, name: 'national_it', trunks: [{ id: 2, name: 'TWT-0212345678' }] },
        { id: 2, name: 'cellphone_it', trunks: [] },
      ]),
    )

    const offered = await syncSetupOutboundRoutes({
      cachedCountry: 'it',
      offeredTrunkKeys: ['2:TWT-0212345678', '5:Vodafone-0698765432'],
    })

    expect(put).not.toHaveBeenCalled()
    expect(offered).toEqual(['2:TWT-0212345678', '5:Vodafone-0698765432'])
  })

  it('should change nothing when every VoIP trunk is already in a route', async () => {
    mocks.getOutboundRoutes.mockResolvedValue(
      parseOutboundRoutes([
        { id: 1, name: 'national_it', trunks: [{ id: 5, name: 'Vodafone-0698765432' }] },
        { id: 2, name: 'cellphone_it', trunks: [{ id: 2, name: 'TWT-0212345678' }] },
      ]),
    )

    await syncSetupOutboundRoutes({ cachedCountry: 'it' })

    expect(post).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()
  })

  it('should add the trunks when the routes were created in the meantime', async () => {
    mocks.getOutboundRoutes
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(parseOutboundRoutes([{ id: 3, name: 'national_it', trunks: [] }]))
    post.mockRejectedValue(routesExistError())

    await syncSetupOutboundRoutes({ cachedCountry: 'it' })

    expect(put).toHaveBeenCalledWith('/outbound-routes/{id}/trunks', {
      params: { path: { id: 3 } },
      body: { trunk_ids: [TWT.id, VODAFONE.id] },
    })
  })

  it('should replace the default routes of another country with the ones of the saved country', async () => {
    mocks.getOutboundRoutes
      .mockResolvedValueOnce(parseOutboundRoutes(ITALIAN_ROUTES))
      .mockResolvedValueOnce(
        parseOutboundRoutes([
          { id: 3, name: 'national_en', trunks: [{ id: 2, name: 'TWT-0212345678' }] },
          { id: 4, name: 'cellphone_en', trunks: [{ id: 5, name: 'Vodafone-0698765432' }] },
        ]),
      )
    put.mockResolvedValue(envelope({ names: ['national_en', 'cellphone_en'], replaced: true }))

    await syncSetupOutboundRoutes({ savedCountry: 'en', cachedCountry: 'it' })

    expect(put.mock.calls).toEqual([
      ['/outbound-routes/defaults', { body: { locale: 'en', trunk_ids: [TWT.id, VODAFONE.id] } }],
    ])
    expect(post).not.toHaveBeenCalled()
  })

  it('should keep the routes that the administrator modified', async () => {
    mocks.getOutboundRoutes.mockResolvedValue(parseOutboundRoutes(ITALIAN_ROUTES))
    put.mockRejectedValueOnce(routesModifiedError())

    await syncSetupOutboundRoutes({ savedCountry: 'en', cachedCountry: '' })

    expect(put).toHaveBeenCalledTimes(1)
    expect(mocks.getOutboundRoutes).toHaveBeenCalledTimes(1)
  })

  it('should not touch the routes of the saved country', async () => {
    mocks.getOutboundRoutes.mockResolvedValue(parseOutboundRoutes(ITALIAN_ROUTES))

    await syncSetupOutboundRoutes({ savedCountry: 'it', cachedCountry: 'en' })

    expect(put).not.toHaveBeenCalled()
  })

  it('should leave the creation of the default routes to the administrator when asked to', async () => {
    mocks.getOutboundRoutes.mockResolvedValue([])

    await expect(
      syncSetupOutboundRoutes(
        { cachedCountry: 'it', offeredTrunkKeys: ['2:TWT-0212345678'] },
        { createDefaults: false },
      ),
    ).resolves.toEqual(['2:TWT-0212345678'])
    expect(post).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()
  })

  it('should report the other errors', async () => {
    mocks.getOutboundRoutes.mockResolvedValue([])
    post.mockRejectedValue(new Error('offline'))

    await expect(syncSetupOutboundRoutes({ cachedCountry: 'it' })).rejects.toThrow('offline')
  })
})

describe('replaceSetupOutboundRoutes', () => {
  let put: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    mocks.getTrunks.mockResolvedValue([VODAFONE, AGENT, GATEWAY, TWT])
    put = vi
      .spyOn(apiV2, 'PUT')
      .mockResolvedValue(envelope({ names: ['national_de'], replaced: true }) as never)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('should leave the creation of the routes to the trunks step when there are none', async () => {
    mocks.getOutboundRoutes.mockResolvedValue([])

    await expect(replaceSetupOutboundRoutes('de')).resolves.toBe('none')
    expect(put).not.toHaveBeenCalled()
  })

  it('should not touch the routes of the same country', async () => {
    mocks.getOutboundRoutes.mockResolvedValue(parseOutboundRoutes(ITALIAN_ROUTES))

    await expect(replaceSetupOutboundRoutes('it')).resolves.toBe('unchanged')
    expect(put).not.toHaveBeenCalled()
  })

  it('should replace the routes of another country keeping the VoIP trunks', async () => {
    mocks.getOutboundRoutes.mockResolvedValue(parseOutboundRoutes(ITALIAN_ROUTES))

    await expect(replaceSetupOutboundRoutes('de')).resolves.toBe('replaced')
    expect(put).toHaveBeenCalledWith('/outbound-routes/defaults', {
      body: { locale: 'de', trunk_ids: [TWT.id, VODAFONE.id] },
    })
  })

  it('should report modified routes and replace them only when forced', async () => {
    mocks.getOutboundRoutes.mockResolvedValue(parseOutboundRoutes(ITALIAN_ROUTES))
    put.mockRejectedValueOnce(routesModifiedError())

    await expect(replaceSetupOutboundRoutes('de')).resolves.toBe('modified')
    await expect(replaceSetupOutboundRoutes('de', { force: true })).resolves.toBe('replaced')
    expect(put).toHaveBeenLastCalledWith('/outbound-routes/defaults', {
      body: { locale: 'de', trunk_ids: [TWT.id, VODAFONE.id], force: true },
    })
  })

  it('should report the other errors', async () => {
    mocks.getOutboundRoutes.mockResolvedValue(parseOutboundRoutes(ITALIAN_ROUTES))
    put.mockRejectedValueOnce(new Error('offline'))

    await expect(replaceSetupOutboundRoutes('de')).rejects.toThrow('offline')
  })
})
