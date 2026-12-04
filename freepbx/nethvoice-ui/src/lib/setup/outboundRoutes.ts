//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { getApiErrorType } from '@/lib/api/errors'
import { apiV2 } from '@/lib/api/v2'
import {
  getOutboundRouteDefaults,
  getOutboundRoutes,
  getSetupVoipTrunkIds,
  planSetupRouteTrunks,
  type OutboundRoute,
} from '@/lib/routes/outbound'
import { getPbxLanguages } from '@/lib/settings/system'
import { derivePbxCountry } from '@/lib/setup/country'
import { getTrunks, type Trunk } from '@/lib/trunks/trunks'

export type SetupCountrySources = {
  cachedCountry: string
  timeZone?: string
}

const resolveCountry = async (
  { cachedCountry, timeZone }: SetupCountrySources,
  countries: string[],
): Promise<string> => {
  const sources = { cached: cachedCountry, routesLocale: '', countries, timeZone }
  const country = derivePbxCountry(sources)

  if (country) {
    return country
  }
  const { defaultLanguage } = await getPbxLanguages()

  return derivePbxCountry({ ...sources, defaultLanguage })
}

const assignNewTrunks = async (routes: OutboundRoute[], trunks: Trunk[]): Promise<void> => {
  for (const { routeId, trunkIds } of planSetupRouteTrunks(routes, trunks)) {
    await apiV2.PUT('/outbound-routes/{id}/trunks', {
      params: { path: { id: routeId } },
      body: { trunk_ids: trunkIds },
    })
  }
}

export const syncSetupOutboundRoutes = async (sources: SetupCountrySources): Promise<void> => {
  const [routes, trunks] = await Promise.all([getOutboundRoutes(), getTrunks()])

  if (routes.length > 0) {
    await assignNewTrunks(routes, trunks)
    return
  }
  const defaults = await getOutboundRouteDefaults()
  const locale = await resolveCountry(sources, defaults.locales)

  if ((defaults.routeNamesByLocale[locale] ?? []).length === 0) {
    return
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
}
