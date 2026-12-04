//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { apiV2, unwrap } from '@/lib/api/v2'

export const DASHBOARD_SUBSCRIPTION_KEY = 'dashboardSubscription'

const UserLimitsResponseSchema = v.object({
  configured: v.pipe(v.number(), v.integer(), v.minValue(0)),
  limit: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
})

export type SubscriptionPlan = 'enterprise' | 'community'

export type DashboardSubscription = {
  plan: SubscriptionPlan
  configuredExtensions: number
  extensionsLimit: number | null
}

export const parseSubscription = (raw: unknown): DashboardSubscription => {
  const { configured, limit } = v.parse(UserLimitsResponseSchema, raw)

  return {
    plan: limit === null ? 'enterprise' : 'community',
    configuredExtensions: configured,
    extensionsLimit: limit,
  }
}

export const getExtensionsUsagePercent = (subscription: DashboardSubscription): number => {
  if (!subscription.extensionsLimit) {
    return 0
  }
  return Math.min(
    100,
    Math.round((subscription.configuredExtensions / subscription.extensionsLimit) * 100),
  )
}

export const isExtensionsLimitReached = (subscription: DashboardSubscription): boolean =>
  subscription.extensionsLimit !== null &&
  subscription.configuredExtensions >= subscription.extensionsLimit

export const getDashboardSubscription = async (
  signal?: AbortSignal,
): Promise<DashboardSubscription> => {
  return parseSubscription(unwrap(await apiV2.GET('/license/user-limits', { signal })))
}
