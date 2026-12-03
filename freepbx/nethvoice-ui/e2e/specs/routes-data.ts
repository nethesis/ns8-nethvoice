//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { v2 } from '../fixtures/mockApi'

type LegacyInboundRoutes = {
  destinations:
    | Record<
        string,
        { description?: string; category?: string; name?: string; [key: string]: unknown }
      >
    | []
  routes: {
    extension?: string | null
    cidnum?: string | null
    description?: string | null
    destination?: string | null
  }[]
}

export const v2InboundRoutes = (legacy: LegacyInboundRoutes) =>
  v2({
    routes: legacy.routes.map((route) => ({
      did: route.extension ?? '',
      cid: route.cidnum ?? '',
      description: route.description ?? '',
      destination: route.destination ?? '',
    })),
    destinations: Object.entries(Array.isArray(legacy.destinations) ? {} : legacy.destinations).map(
      ([destination, item]) => ({
        destination,
        description: item.description ?? '',
        category: item.category || item.name || '',
      }),
    ),
  })

type LegacyDefaults = Record<
  string,
  { name: string; trunks?: { trunkid: number | string; name?: string }[] }[]
>

export const v2OutboundRouteTemplates = (legacy: LegacyDefaults | string[]) => {
  const defaults: LegacyDefaults = Array.isArray(legacy)
    ? Object.fromEntries(legacy.map((locale) => [locale, []]))
    : legacy
  const first = Object.values(defaults)[0] ?? []

  return v2({
    templates: Object.entries(defaults).map(([locale, routes]) => ({
      locale,
      routes: routes.map((route) => route.name),
    })),
    trunks: (first[0]?.trunks ?? []).map((trunk) => ({
      id: Number(trunk.trunkid),
      name: trunk.name ?? '',
    })),
  })
}

export const v2PbxLanguage = (legacy: Record<string, { default: boolean }>) =>
  v2({
    language: Object.entries(legacy).find(([, value]) => value.default)?.[0] ?? null,
    languages: Object.keys(legacy),
  })
