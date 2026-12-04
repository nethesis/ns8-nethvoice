//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { getApiErrorType } from '@/lib/api/errors'
import { apiV2, unwrap } from '@/lib/api/v2'
import { compareNatural, matchesText } from '@/lib/common'
import { OUTBOUND_ROUTE_ADVANCED_URL } from '@/lib/config'
import { getTrunkManagement, getTrunks, isGatewayTrunkName, type Trunk } from '@/lib/trunks/trunks'

export const OUTBOUND_ROUTES_KEY = 'outboundRoutes'
export const OUTBOUND_ROUTE_DEFAULTS_KEY = 'outboundRouteDefaults'

export const OUTBOUND_ROUTE_KINDS = ['national', 'cellphone', 'international', 'toll'] as const

export type OutboundRouteKind = (typeof OUTBOUND_ROUTE_KINDS)[number]

export const OUTBOUND_ROUTE_SORT_KEYS = ['position', 'name'] as const

export type OutboundRouteSortKey = (typeof OUTBOUND_ROUTE_SORT_KEYS)[number]

export type RouteTrunkState = 'active' | 'disabled' | 'deleted' | 'voice_agents'

export type OutboundRouteErrorCode =
  'route_not_found' | 'no_default_routes' | 'routes_already_exist'

export class OutboundRouteError extends Error {
  readonly code: OutboundRouteErrorCode

  constructor(code: OutboundRouteErrorCode) {
    super(code)
    this.name = 'OutboundRouteError'
    this.code = code
  }
}

export const isOutboundRouteError = (error: unknown): error is OutboundRouteError =>
  error instanceof OutboundRouteError

const DEFAULT_ROUTE_NAME = new RegExp(`^(${OUTBOUND_ROUTE_KINDS.join('|')})_([a-z]{2,})$`)

const TrunkSchema = v.pipe(
  v.object({
    id: v.pipe(v.number(), v.integer()),
    name: v.nullish(v.string(), ''),
  }),
  v.transform(({ id, name }) => ({ id, name: name || String(id) })),
)

const RouteSchema = v.object({
  id: v.pipe(v.number(), v.integer()),
  name: v.string(),
  trunks: v.array(TrunkSchema),
})

const RoutesResponseSchema = v.array(RouteSchema)

const TemplatesResponseSchema = v.object({
  templates: v.array(v.object({ locale: v.string(), routes: v.array(v.string()) })),
  trunks: v.array(TrunkSchema),
})

export const DefaultRoutesSchema = v.object({
  country: v.pipe(v.string(), v.nonEmpty('routes.country_required')),
})

export type RouteTrunk = {
  id: number
  name: string
}

export type OutboundRoute = {
  id: number
  name: string
  kind: OutboundRouteKind | null
  locale: string
  trunks: RouteTrunk[]
}

export type OutboundRouteDefaults = {
  locales: string[]
  routeNamesByLocale: Record<string, string[]>
  trunks: RouteTrunk[]
}

type CreateDefaultsRequest = { locale: string; trunk_ids: number[] }

export const parseRouteName = (
  name: string,
): { kind: OutboundRouteKind | null; locale: string } => {
  const match = DEFAULT_ROUTE_NAME.exec(name)
  const kind = OUTBOUND_ROUTE_KINDS.find((item) => item === match?.[1]) ?? null

  return { kind, locale: kind && match ? match[2] : '' }
}

export const parseOutboundRoutes = (raw: unknown): OutboundRoute[] =>
  v.parse(RoutesResponseSchema, raw).map((route) => ({
    id: route.id,
    name: route.name,
    ...parseRouteName(route.name),
    trunks: route.trunks,
  }))

export const parseOutboundRouteDefaults = (raw: unknown): OutboundRouteDefaults => {
  const { templates, trunks } = v.parse(TemplatesResponseSchema, raw)

  return {
    locales: templates.map((template) => template.locale),
    routeNamesByLocale: Object.fromEntries(
      templates.map((template) => [template.locale, template.routes]),
    ),
    trunks,
  }
}

export const getRoutesLocale = (routes: Pick<OutboundRoute, 'locale'>[]): string =>
  routes.find((route) => route.locale)?.locale ?? ''

export const isOutboundTrunk = (trunk: Trunk): boolean =>
  !trunk.disabled && getTrunkManagement(trunk) !== 'voice_agents'

export const getRouteTrunkState = (
  trunkId: number,
  trunks: Trunk[] | undefined,
): RouteTrunkState => {
  if (!trunks) {
    return 'active'
  }
  const trunk = trunks.find((item) => item.id === trunkId)

  if (!trunk) {
    return 'deleted'
  }
  if (getTrunkManagement(trunk) === 'voice_agents') {
    return 'voice_agents'
  }
  return trunk.disabled ? 'disabled' : 'active'
}

export const getOutboundTrunks = (candidates: RouteTrunk[], trunks: Trunk[]): RouteTrunk[] =>
  candidates.filter((candidate) =>
    trunks.some((trunk) => trunk.id === candidate.id && isOutboundTrunk(trunk)),
  )

export const buildCreateDefaultsRequest = (
  locale: string,
  defaults: OutboundRouteDefaults,
  trunks: Trunk[],
): CreateDefaultsRequest => ({
  locale,
  trunk_ids: getOutboundTrunks(defaults.trunks, trunks).map((trunk) => trunk.id),
})

export const buildRouteTrunkIds = (trunks: RouteTrunk[], existingTrunks?: Trunk[]): number[] =>
  (existingTrunks
    ? trunks.filter((item) => existingTrunks.some((trunk) => trunk.id === item.id))
    : trunks
  ).map((trunk) => trunk.id)

export const getSetupVoipTrunkIds = (trunks: Trunk[]): number[] =>
  trunks
    .filter((trunk) => isOutboundTrunk(trunk) && !isGatewayTrunkName(trunk.name))
    .map((trunk) => trunk.id)
    .sort((a, b) => a - b)

export type RouteTrunksUpdate = { routeId: number; trunkIds: number[] }

export const getSetupTrunkKeys = (trunks: Trunk[]): string[] => {
  const ids = getSetupVoipTrunkIds(trunks)

  return trunks
    .filter((trunk) => ids.includes(trunk.id))
    .map((trunk) => `${trunk.id}:${trunk.name}`)
    .sort()
}

export const planSetupRouteTrunks = (
  routes: OutboundRoute[],
  trunks: Trunk[],
  offeredTrunkKeys: readonly string[] = [],
): RouteTrunksUpdate[] => {
  const assigned = new Set(routes.flatMap((route) => route.trunks.map((trunk) => trunk.id)))
  const offered = new Set(offeredTrunkKeys)
  const added = getSetupVoipTrunkIds(trunks).filter(
    (id) =>
      !assigned.has(id) &&
      !trunks.some((trunk) => trunk.id === id && offered.has(`${trunk.id}:${trunk.name}`)),
  )

  if (added.length === 0) {
    return []
  }
  return routes
    .filter((route) => route.kind !== null)
    .map((route) => ({
      routeId: route.id,
      trunkIds: [...buildRouteTrunkIds(route.trunks, trunks), ...added],
    }))
}

export const getAvailableTrunks = (
  allTrunks: RouteTrunk[],
  assigned: RouteTrunk[],
  trunks?: Trunk[],
): RouteTrunk[] =>
  (trunks ? getOutboundTrunks(allTrunks, trunks) : allTrunks).filter(
    (trunk) => !assigned.some((item) => item.id === trunk.id),
  )

export type NoTrunksToAddReason = 'no_trunks' | 'no_enabled_trunks' | 'all_assigned'

export const getNoTrunksToAddReason = (
  allTrunks: RouteTrunk[],
  trunks: Trunk[],
): NoTrunksToAddReason => {
  if (getOutboundTrunks(allTrunks, trunks).length > 0) {
    return 'all_assigned'
  }
  return trunks.some(
    (trunk) => trunk.disabled && allTrunks.some((candidate) => candidate.id === trunk.id),
  )
    ? 'no_enabled_trunks'
    : 'no_trunks'
}

export const hasActiveTrunk = (routeTrunks: RouteTrunk[], trunks: Trunk[] | undefined): boolean =>
  routeTrunks.some((trunk) => getRouteTrunkState(trunk.id, trunks) === 'active')

export const moveItem = <T>(items: T[], from: number, to: number): T[] => {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) {
    return items
  }
  const moved = [...items]
  const [item] = moved.splice(from, 1)

  moved.splice(to, 0, item)
  return moved
}

export const haveSameTrunks = (a: RouteTrunk[], b: RouteTrunk[]): boolean =>
  a.length === b.length && a.every((trunk, index) => trunk.id === b[index].id)

export const filterOutboundRoutes = (
  routes: OutboundRoute[],
  textFilter: string,
  describeRoute: (route: OutboundRoute) => string[],
): OutboundRoute[] =>
  routes.filter((route) =>
    matchesText(
      textFilter,
      route.name,
      ...describeRoute(route),
      ...route.trunks.map((trunk) => trunk.name),
    ),
  )

export const sortOutboundRoutes = (
  routes: OutboundRoute[],
  sortKey: OutboundRouteSortKey,
  descending: boolean,
  getRouteTitle: (route: OutboundRoute) => string,
): OutboundRoute[] => {
  const sorted =
    sortKey === 'name'
      ? [...routes].sort(
          (a, b) => compareNatural(getRouteTitle(a), getRouteTitle(b)) || a.id - b.id,
        )
      : [...routes]

  return descending ? sorted.reverse() : sorted
}

export const getOutboundRouteAdvancedUrl = (route: Pick<OutboundRoute, 'id'>): string =>
  `${OUTBOUND_ROUTE_ADVANCED_URL}${encodeURIComponent(route.id)}`

export const getOutboundRoutes = async (): Promise<OutboundRoute[]> =>
  parseOutboundRoutes(unwrap(await apiV2.GET('/outbound-routes')).routes)

export const getOutboundRouteDefaults = async (): Promise<OutboundRouteDefaults> =>
  parseOutboundRouteDefaults(unwrap(await apiV2.GET('/outbound-routes/templates')))

export const postDefaultOutboundRoutes = async (locale: string): Promise<void> => {
  if ((await getOutboundRoutes()).length > 0) {
    throw new OutboundRouteError('routes_already_exist')
  }
  const [defaults, trunks] = await Promise.all([getOutboundRouteDefaults(), getTrunks()])

  if ((defaults.routeNamesByLocale[locale] ?? []).length === 0) {
    throw new OutboundRouteError('no_default_routes')
  }
  try {
    await apiV2.POST('/outbound-routes/defaults', {
      body: buildCreateDefaultsRequest(locale, defaults, trunks),
    })
  } catch (error) {
    if (getApiErrorType(error) === 'routes_already_exist') {
      throw new OutboundRouteError('routes_already_exist')
    }
    throw error
  }
}

export const postOutboundRouteTrunks = async (
  routeId: number,
  trunks: RouteTrunk[],
): Promise<void> => {
  const existingTrunks = await getTrunks()

  try {
    await apiV2.PUT('/outbound-routes/{id}/trunks', {
      params: { path: { id: routeId } },
      body: { trunk_ids: buildRouteTrunkIds(trunks, existingTrunks) },
    })
  } catch (error) {
    if (getApiErrorType(error) === 'route_not_found') {
      throw new OutboundRouteError('route_not_found')
    }
    throw error
  }
}

export const refreshFreepbxSession = async (): Promise<void> => {
  await apiV2.POST('/freepbx-sessions').catch(() => undefined)
}
