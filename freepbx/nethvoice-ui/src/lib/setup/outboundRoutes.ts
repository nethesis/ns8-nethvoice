//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { getApiErrorType } from '@/lib/api/errors'
import { apiV2, unwrap } from '@/lib/api/v2'
import {
  getOutboundRouteDefaults,
  getOutboundRoutes,
  getRoutesLocale,
  getSetupTrunkKeys,
  getSetupVoipTrunkIds,
  planSetupRouteTrunks,
  type OutboundRoute,
} from '@/lib/routes/outbound'
import { getPbxLanguages } from '@/lib/settings/system'
import { derivePbxCountry } from '@/lib/setup/country'
import { getTrunks, type Trunk } from '@/lib/trunks/trunks'

export type SetupCountrySources = {
  savedCountry?: string
  cachedCountry: string
  timeZone?: string
  offeredTrunkKeys?: readonly string[]
}

export type ReplaceRoutesResult = 'none' | 'unchanged' | 'replaced' | 'modified'

const resolveCountry = async (
  { savedCountry, cachedCountry, timeZone }: SetupCountrySources,
  countries: string[],
): Promise<string> => {
  const sources = {
    saved: savedCountry,
    cached: cachedCountry,
    routesLocale: '',
    countries,
    timeZone,
  }
  const country = derivePbxCountry(sources)

  if (country) {
    return country
  }
  const { defaultLanguage } = await getPbxLanguages()

  return derivePbxCountry({ ...sources, defaultLanguage })
}

const assignNewTrunks = async (
  routes: OutboundRoute[],
  trunks: Trunk[],
  offeredTrunkKeys: readonly string[] = [],
): Promise<void> => {
  for (const { routeId, trunkIds } of planSetupRouteTrunks(routes, trunks, offeredTrunkKeys)) {
    await apiV2.PUT('/outbound-routes/{id}/trunks', {
      params: { path: { id: routeId } },
      body: { trunk_ids: trunkIds },
    })
  }
}

const putDefaultRoutes = async (
  locale: string,
  trunks: Trunk[],
  force: boolean,
): Promise<ReplaceRoutesResult> => {
  try {
    const { replaced } = unwrap(
      await apiV2.PUT('/outbound-routes/defaults', {
        body: { locale, trunk_ids: getSetupVoipTrunkIds(trunks), ...(force ? { force } : {}) },
      }),
    )

    return replaced ? 'replaced' : 'unchanged'
  } catch (error) {
    if (getApiErrorType(error) === 'routes_modified') {
      return 'modified'
    }
    throw error
  }
}

export const replaceSetupOutboundRoutes = async (
  locale: string,
  { force = false }: { force?: boolean } = {},
): Promise<ReplaceRoutesResult> => {
  const routes = await getOutboundRoutes()

  if (routes.length === 0 || (!force && getRoutesLocale(routes) === locale)) {
    return routes.length === 0 ? 'none' : 'unchanged'
  }
  return putDefaultRoutes(locale, await getTrunks(), force)
}

export const syncSetupOutboundRoutes = async (
  sources: SetupCountrySources,
  { createDefaults = true }: { createDefaults?: boolean } = {},
): Promise<string[]> => {
  const [routes, trunks] = await Promise.all([getOutboundRoutes(), getTrunks()])
  const offered = getSetupTrunkKeys(trunks)

  if (routes.length === 0 && !createDefaults) {
    return [...(sources.offeredTrunkKeys ?? [])]
  }

  if (routes.length > 0) {
    const savedCountry = sources.savedCountry ?? ''
    const replaced =
      savedCountry !== '' &&
      getRoutesLocale(routes) !== savedCountry &&
      (await putDefaultRoutes(savedCountry, trunks, false)) === 'replaced'

    await assignNewTrunks(
      replaced ? await getOutboundRoutes() : routes,
      trunks,
      sources.offeredTrunkKeys,
    )
    return offered
  }
  const defaults = await getOutboundRouteDefaults()
  const locale = await resolveCountry(sources, defaults.locales)

  if ((defaults.routeNamesByLocale[locale] ?? []).length === 0) {
    return []
  }

  try {
    await apiV2.POST('/outbound-routes/defaults', {
      body: { locale, trunk_ids: getSetupVoipTrunkIds(trunks) },
    })
  } catch (error) {
    if (getApiErrorType(error) !== 'routes_already_exist') {
      throw error
    }
    await assignNewTrunks(await getOutboundRoutes(), trunks)
  }
  return offered
}
