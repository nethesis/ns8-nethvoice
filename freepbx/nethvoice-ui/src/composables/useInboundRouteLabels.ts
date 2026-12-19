//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { useI18n } from 'vue-i18n'
import {
  describeInboundDestination,
  isInvalidDestination,
  type InboundRoute,
  type RouteDestination,
} from '@/lib/routes/inbound'

export function useInboundRouteLabels() {
  const { t, te } = useI18n()

  const getRouteName = (route: Pick<InboundRoute, 'number' | 'cid'>): string => {
    if (route.number) {
      return route.cid
        ? t('routes.route_from', { did: route.number, cid: route.cid })
        : route.number
    }
    return route.cid ? t('routes.any_did_from', { cid: route.cid }) : t('routes.any_did')
  }

  const getDisplayName = (route: Pick<InboundRoute, 'number' | 'cid' | 'description'>): string =>
    route.description.trim() || getRouteName(route)

  const describeHangup = (variant: string): string | null =>
    te(`visual_plan.hangup_variants.${variant}`)
      ? t(`visual_plan.hangup_variants.${variant}`)
      : null

  const describeDestination = (destination: RouteDestination): string =>
    isInvalidDestination(destination)
      ? t('routes.invalid_destination')
      : describeInboundDestination(
          destination,
          (kind) => t(`routes.destination_kind.${kind}`),
          describeHangup,
        )

  return {
    getRouteName,
    getDisplayName,
    describeDestination,
    describeHangup,
    isInvalidDestination,
  }
}
