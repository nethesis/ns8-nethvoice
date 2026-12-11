//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/errors'
import { apiV2 } from '@/lib/api/v2'
import * as v from 'valibot'
import {
  buildCreateDefaultsRequest,
  buildRouteTrunkIds,
  DefaultRoutesSchema,
  filterOutboundRoutes,
  getAvailableTrunks,
  getNoTrunksToAddReason,
  getOutboundRouteAdvancedUrl,
  getOutboundTrunks,
  getRouteTrunkState,
  getRoutesLocale,
  getSetupVoipTrunkIds,
  hasActiveTrunk,
  haveSameTrunks,
  isOutboundRouteError,
  moveItem,
  parseOutboundRouteDefaults,
  parseOutboundRoutes,
  parseRouteName,
  getSetupTrunkKeys,
  planSetupRouteTrunks,
  postOutboundRouteTrunks,
  refreshFreepbxSession,
  sortOutboundRoutes,
  type OutboundRoute,
} from './outbound'
import type { Trunk } from '@/lib/trunks/trunks'

const TWT = { id: 2, name: 'TWT-0212345678' }
const TIM = { id: 3, name: 'TIM-0114455667' }
const VODAFONE = { id: 5, name: 'Vodafone-0698765432' }

const AGENT = { id: 1, name: 'VoiceAgentTrunk_2' }

const BACKUP = { id: 7, name: 'Backup' }

const toTrunk = (trunk: { id: number; name: string }, values: Partial<Trunk> = {}): Trunk => ({
  id: trunk.id,
  name: trunk.name,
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

const TRUNKS: Trunk[] = [
  toTrunk(AGENT, { provider: 'satellite-agent' }),
  toTrunk(TWT),
  toTrunk(TIM),
  toTrunk(VODAFONE),
  toTrunk(BACKUP, { disabled: true }),
]

const ROUTES_RESPONSE = [
  { id: 4, name: 'toll_it', trunks: [] },
  {
    id: 1,
    name: 'national_it',
    trunks: [
      { id: 2, name: 'TWT-0212345678' },
      { id: 3, name: 'TIM-0114455667' },
    ],
  },
  { id: 9, name: 'Emergency calls', trunks: [{ id: 5, name: null }] },
]

const TEMPLATES_RESPONSE = {
  templates: [
    { locale: 'en', routes: ['national_en', 'cellphone_en'] },
    { locale: 'it', routes: ['national_it', 'cellphone_it'] },
  ],
  trunks: [{ id: 2, name: 'TWT-0212345678' }],
}

describe('parseRouteName', () => {
  it('should split the name of a default route', () => {
    expect(parseRouteName('international_it')).toEqual({ kind: 'international', locale: 'it' })
    expect(parseRouteName('toll_en')).toEqual({ kind: 'toll', locale: 'en' })
  })

  it('should treat any other name as a custom route', () => {
    expect(parseRouteName('Emergency calls')).toEqual({ kind: null, locale: '' })
    expect(parseRouteName('national')).toEqual({ kind: null, locale: '' })
    expect(parseRouteName('my_national_it')).toEqual({ kind: null, locale: '' })
  })
})

describe('parseOutboundRoutes', () => {
  it('should keep the order of the routes and of their trunks', () => {
    expect(parseOutboundRoutes(ROUTES_RESPONSE)).toEqual([
      { id: 4, name: 'toll_it', kind: 'toll', locale: 'it', trunks: [] },
      { id: 1, name: 'national_it', kind: 'national', locale: 'it', trunks: [TWT, TIM] },
      {
        id: 9,
        name: 'Emergency calls',
        kind: null,
        locale: '',
        trunks: [{ id: 5, name: '5' }],
      },
    ])
  })

  it('should reject an unexpected shape', () => {
    expect(() => parseOutboundRoutes({})).toThrow()
    expect(() => parseOutboundRoutes([{ id: '1', name: 'x', trunks: [] }])).toThrow()
    expect(() => parseOutboundRoutes([{ route_id: 1, name: 'x', trunks: [] }])).toThrow()
  })
})

describe('parseOutboundRouteDefaults', () => {
  it('should list locales, route names and the available trunks', () => {
    expect(parseOutboundRouteDefaults(TEMPLATES_RESPONSE)).toEqual({
      locales: ['en', 'it'],
      routeNamesByLocale: {
        en: ['national_en', 'cellphone_en'],
        it: ['national_it', 'cellphone_it'],
      },
      trunks: [TWT],
    })
  })

  it('should accept a PBX without templates', () => {
    expect(parseOutboundRouteDefaults({ templates: [], trunks: [] })).toEqual({
      locales: [],
      routeNamesByLocale: {},
      trunks: [],
    })
  })
})

describe('getRoutesLocale', () => {
  it('should read the locale from the first default route', () => {
    expect(getRoutesLocale(parseOutboundRoutes(ROUTES_RESPONSE))).toBe('it')
  })

  it('should return an empty string when every route is custom', () => {
    expect(getRoutesLocale([{ locale: '' }])).toBe('')
    expect(getRoutesLocale([])).toBe('')
  })
})

describe('buildCreateDefaultsRequest', () => {
  it('should create the routes of the locale with every available trunk', () => {
    const defaults = parseOutboundRouteDefaults(TEMPLATES_RESPONSE)

    expect(buildCreateDefaultsRequest('it', defaults, TRUNKS)).toEqual({
      locale: 'it',
      trunk_ids: [2],
    })
  })

  it('should leave out the trunks of the AI agents and the disabled trunks', () => {
    const defaults = parseOutboundRouteDefaults({
      templates: [{ locale: 'it', routes: ['national_it'] }],
      trunks: [AGENT, TWT, BACKUP, TIM],
    })

    expect(buildCreateDefaultsRequest('it', defaults, TRUNKS)).toEqual({
      locale: 'it',
      trunk_ids: [2, 3],
    })
  })
})

describe('buildRouteTrunkIds', () => {
  it('should keep the order of the trunks', () => {
    expect(buildRouteTrunkIds([VODAFONE, TWT])).toEqual([5, 2])
  })

  it('should drop the trunks that do not exist anymore', () => {
    expect(buildRouteTrunkIds([VODAFONE, TWT], [toTrunk(TWT)])).toEqual([2])
  })
})

describe('getAvailableTrunks', () => {
  it('should leave out the trunks already in the route', () => {
    expect(getAvailableTrunks([TWT, TIM, VODAFONE], [TIM])).toEqual([TWT, VODAFONE])
    expect(getAvailableTrunks([TWT], [TWT])).toEqual([])
  })

  it('should leave out the trunks of the AI agents and the disabled trunks', () => {
    expect(getAvailableTrunks([AGENT, TWT, BACKUP, TIM], [TIM], TRUNKS)).toEqual([TWT])
  })
})

describe('getOutboundTrunks', () => {
  it('should keep only the enabled trunks that can place calls', () => {
    expect(getOutboundTrunks([AGENT, TWT, BACKUP, { id: 42, name: '42' }], TRUNKS)).toEqual([TWT])
  })
})

describe('getSetupVoipTrunkIds', () => {
  it('should list the enabled VoIP trunks in creation order', () => {
    const gateway = toTrunk({ id: 4, name: 'Patton_0b1cdd_isdn_0' })

    expect(getSetupVoipTrunkIds([...TRUNKS].reverse().concat(gateway))).toEqual([2, 3, 5])
  })
})

describe('planSetupRouteTrunks', () => {
  const routes = parseOutboundRoutes([
    { id: 1, name: 'national_it', trunks: [VODAFONE, TWT] },
    { id: 2, name: 'cellphone_it', trunks: [] },
    { id: 9, name: 'Emergency calls', trunks: [] },
  ])

  it('should append the trunks no route uses to every default route', () => {
    expect(planSetupRouteTrunks(routes, TRUNKS)).toEqual([
      { routeId: 1, trunkIds: [VODAFONE.id, TWT.id, TIM.id] },
      { routeId: 2, trunkIds: [TIM.id] },
    ])
  })

  it('should keep the routes as they are when every VoIP trunk is already used', () => {
    expect(planSetupRouteTrunks(routes, [toTrunk(TWT), toTrunk(VODAFONE)])).toEqual([])
    expect(planSetupRouteTrunks(routes, [])).toEqual([])
  })

  it('should not add again the trunks already offered to the routes', () => {
    const offered = getSetupTrunkKeys(TRUNKS)

    expect(planSetupRouteTrunks(routes, TRUNKS, offered)).toEqual([])
    const reused = TRUNKS.map((trunk) =>
      trunk.id === TIM.id ? toTrunk({ id: TIM.id, name: 'Fastweb-0200000000' }) : trunk,
    )

    expect(planSetupRouteTrunks(routes, reused, offered)).toEqual([
      { routeId: 1, trunkIds: [VODAFONE.id, TWT.id, TIM.id] },
      { routeId: 2, trunkIds: [TIM.id] },
    ])
  })

  it('should leave out the trunks deleted in the meantime', () => {
    expect(planSetupRouteTrunks(routes, [toTrunk(TWT), toTrunk(TIM)])).toEqual([
      { routeId: 1, trunkIds: [TWT.id, TIM.id] },
      { routeId: 2, trunkIds: [TIM.id] },
    ])
  })
})

describe('getRouteTrunkState', () => {
  it('should describe the trunks of a route', () => {
    expect(getRouteTrunkState(2, TRUNKS)).toBe('active')
    expect(getRouteTrunkState(7, TRUNKS)).toBe('disabled')
    expect(getRouteTrunkState(1, TRUNKS)).toBe('voice_agents')
    expect(getRouteTrunkState(42, TRUNKS)).toBe('deleted')
  })

  it('should not flag anything before the trunks are loaded', () => {
    expect(getRouteTrunkState(42, undefined)).toBe('active')
  })
})

describe('getNoTrunksToAddReason', () => {
  it('should tell why no trunk can be added', () => {
    expect(getNoTrunksToAddReason([TWT, TIM], TRUNKS)).toBe('all_assigned')
    expect(getNoTrunksToAddReason([AGENT, BACKUP], TRUNKS)).toBe('no_enabled_trunks')
    expect(getNoTrunksToAddReason([AGENT], TRUNKS)).toBe('no_trunks')
    expect(getNoTrunksToAddReason([], TRUNKS)).toBe('no_trunks')
  })
})

describe('hasActiveTrunk', () => {
  it('should find an enabled trunk in the route', () => {
    expect(hasActiveTrunk([BACKUP, TWT], TRUNKS)).toBe(true)
    expect(hasActiveTrunk([BACKUP, AGENT, { id: 42, name: '42' }], TRUNKS)).toBe(false)
    expect(hasActiveTrunk([], TRUNKS)).toBe(false)
  })

  it('should not flag anything before the trunks are loaded', () => {
    expect(hasActiveTrunk([BACKUP], undefined)).toBe(true)
  })
})

describe('moveItem', () => {
  it('should move an item up or down', () => {
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b'])
    expect(moveItem(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c'])
  })

  it('should ignore a move outside of the list', () => {
    const items = ['a', 'b']

    expect(moveItem(items, 0, 2)).toBe(items)
    expect(moveItem(items, -1, 0)).toBe(items)
    expect(moveItem(items, 1, 1)).toBe(items)
  })

  it('should not change the given list', () => {
    const items = ['a', 'b', 'c']

    moveItem(items, 0, 2)
    expect(items).toEqual(['a', 'b', 'c'])
  })
})

describe('haveSameTrunks', () => {
  it('should compare trunks and their order', () => {
    expect(haveSameTrunks([TWT, TIM], [TWT, TIM])).toBe(true)
    expect(haveSameTrunks([TWT, TIM], [TIM, TWT])).toBe(false)
    expect(haveSameTrunks([TWT], [TWT, TIM])).toBe(false)
    expect(haveSameTrunks([], [])).toBe(true)
  })
})

describe('filterOutboundRoutes', () => {
  const routes = parseOutboundRoutes(ROUTES_RESPONSE)
  const describeRoute = (route: OutboundRoute) => [route.kind === 'toll' ? 'Premium numbers' : '']
  const filter = (text: string) =>
    filterOutboundRoutes(routes, text, describeRoute).map((route) => route.id)

  it('should match name, translated labels and trunks', () => {
    expect(filter('')).toEqual([4, 1, 9])
    expect(filter('premium')).toEqual([4])
    expect(filter('emergency')).toEqual([9])
    expect(filter('tim-01')).toEqual([1])
    expect(filter('nothing')).toEqual([])
  })
})

describe('sortOutboundRoutes', () => {
  const routes = parseOutboundRoutes(ROUTES_RESPONSE)
  const getRouteTitle = (route: OutboundRoute) => route.name
  const sort = (key: 'position' | 'name', descending = false) =>
    sortOutboundRoutes(routes, key, descending, getRouteTitle).map((route) => route.id)

  it('should keep the dialplan order by default', () => {
    expect(sort('position')).toEqual([4, 1, 9])
    expect(sort('position', true)).toEqual([9, 1, 4])
  })

  it('should sort by title', () => {
    expect(sort('name')).toEqual([9, 1, 4])
    expect(sort('name', true)).toEqual([4, 1, 9])
  })
})

describe('getOutboundRouteAdvancedUrl', () => {
  it('should point to the FreePBX form of the route', () => {
    expect(getOutboundRouteAdvancedUrl({ id: 7 })).toBe(
      '/freepbx/admin/config.php?display=routing&view=form&id=7',
    )
  })
})

describe('DefaultRoutesSchema', () => {
  it('should require a country', () => {
    const result = v.safeParse(DefaultRoutesSchema, { country: '' })

    expect(result.success).toBe(false)
    expect(result.issues?.[0].message).toBe('routes.country_required')
    expect(v.safeParse(DefaultRoutesSchema, { country: 'it' }).success).toBe(true)
  })
})

describe('REST API v2 calls', () => {
  const envelope = (data: unknown) =>
    ({ data: { code: 200, message: 'ok', data }, response: new Response() }) as never

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('should replace the trunks of one route, leaving out the deleted trunks', async () => {
    vi.spyOn(apiV2, 'GET').mockResolvedValue(envelope({ trunks: [] }))
    const put = vi.spyOn(apiV2, 'PUT').mockResolvedValue(envelope(null))

    await postOutboundRouteTrunks(4, [VODAFONE, TWT])
    expect(put).toHaveBeenCalledWith('/outbound-routes/{id}/trunks', {
      params: { path: { id: 4 } },
      body: { trunk_ids: [] },
    })
  })

  it('should report a route deleted in the meantime', async () => {
    vi.spyOn(apiV2, 'GET').mockResolvedValue(envelope({ trunks: [] }))
    vi.spyOn(apiV2, 'PUT').mockRejectedValue(
      new ApiError({
        status: 404,
        method: 'PUT',
        url: '/outbound-routes/4/trunks',
        body: { code: 404, message: 'outbound route not found', data: { type: 'route_not_found' } },
      }),
    )

    const error = await postOutboundRouteTrunks(4, [TWT]).catch((reason: unknown) => reason)

    expect(isOutboundRouteError(error) && error.code).toBe('route_not_found')
  })

  it('should open the FreePBX session without failing', async () => {
    const post = vi.spyOn(apiV2, 'POST').mockRejectedValue(new Error('offline'))

    await expect(refreshFreepbxSession()).resolves.toBeUndefined()
    expect(post).toHaveBeenCalledWith('/freepbx-sessions')
  })
})
