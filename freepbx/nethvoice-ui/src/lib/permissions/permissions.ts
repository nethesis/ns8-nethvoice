//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { apiV2, unwrap } from '@/lib/api/v2'
import {
  getCurrentSetupRoute,
  getInternalRedirect,
  getWizardRedirect,
  isSetupRoute,
  type NamedRoute,
} from '@/lib/setup/guard'
import type { WizardState } from '@/lib/setup/wizard'

export const ME_KEY = 'me'

export const SUPERADMIN = 'superadmin'

export const SECTIONS = [
  'dashboard',
  'users',
  'trunks',
  'routes',
  'phones',
  'agents',
  'integrations',
] as const

export const AGENTS_SECTION = 'agents'

export type Section = (typeof SECTIONS)[number]

export type Permission = Section | typeof SUPERADMIN

export type Me = {
  username: string
  permissions: Permission[]
  readOnly: Section[]
  administrator: boolean
  twoFactorRequired: boolean
  twoFactorSetupRequired: boolean
  freepbxAccess: boolean
}

export const NO_ACCESS_ROUTE = 'no-access'

export const SETUP_PENDING_ROUTE = 'setup-pending'

export const TWO_FACTOR_SETUP_ROUTE = 'two-factor-setup'

const DASHBOARD_ROUTE: NamedRoute = { name: 'dashboard' }

// Pages that are not a destination of their own: after the two-factor enrollment the default page
// is chosen again instead.
const NOT_REQUESTED_ROUTES: readonly unknown[] = [
  DASHBOARD_ROUTE.name,
  NO_ACCESS_ROUTE,
  SETUP_PENDING_ROUTE,
  TWO_FACTOR_SETUP_ROUTE,
  'login',
]

export type TwoFactorSetupRoute = { name: string; query: { redirect?: string } }

export const getTwoFactorSetupRoute = (requested: {
  name?: unknown
  fullPath: string
}): TwoFactorSetupRoute => {
  const redirect = NOT_REQUESTED_ROUTES.includes(requested.name)
    ? null
    : getInternalRedirect(requested.fullPath)

  return { name: TWO_FACTOR_SETUP_ROUTE, query: redirect ? { redirect } : {} }
}

const SETUP_ROUTE: NamedRoute = { name: 'setup' }

const PERMISSIONS: readonly string[] = [SUPERADMIN, ...SECTIONS]

const isPermission = (value: string): value is Permission => PERMISSIONS.includes(value)

const isSection = (value: string): value is Section =>
  (SECTIONS as readonly string[]).includes(value)

const MeSchema = v.object({
  username: v.string(),
  permissions: v.array(v.string()),
  read_only: v.optional(v.array(v.string()), []),
  administrator: v.optional(v.boolean(), false),
  two_factor_required: v.optional(v.boolean(), false),
  two_factor_setup_required: v.optional(v.boolean(), false),
  freepbx_access: v.optional(v.boolean(), false),
})

export const parseMe = (raw: unknown): Me => {
  const me = v.parse(MeSchema, raw)
  const permissions = me.permissions.filter(isPermission)

  return {
    username: me.username,
    permissions,
    readOnly: isSuperadmin(permissions)
      ? []
      : me.read_only.filter(isSection).filter((section) => permissions.includes(section)),
    administrator: me.administrator,
    twoFactorRequired: me.two_factor_required,
    twoFactorSetupRequired: me.two_factor_setup_required,
    freepbxAccess: me.freepbx_access,
  }
}

export const getMe = async (signal?: AbortSignal): Promise<Me> => {
  return parseMe(unwrap(await apiV2.GET('/me', { signal })).me)
}

export const isSuperadmin = (permissions: readonly Permission[]): boolean =>
  permissions.includes(SUPERADMIN)

export const canAccess = (permissions: readonly Permission[], permission: Permission): boolean =>
  isSuperadmin(permissions) || permissions.includes(permission)

export const canWrite = (
  permissions: readonly Permission[],
  readOnly: readonly Section[],
  section: Section,
): boolean => canAccess(permissions, section) && !readOnly.includes(section)

export const isReadOnlyAdmin = (
  permissions: readonly Permission[],
  readOnly: readonly Section[],
): boolean => {
  const sections = getAllowedSections(permissions)
  return sections.length > 0 && sections.every((section) => readOnly.includes(section))
}

export const getAllowedSections = (permissions: readonly Permission[]): Section[] =>
  SECTIONS.filter((section) => canAccess(permissions, section))

export const getFirstAllowedRoute = (
  permissions: readonly Permission[],
  unavailable: readonly Section[] = [],
): NamedRoute => {
  const sections = getAllowedSections(permissions).filter(
    (section) => !unavailable.includes(section),
  )
  const [section] = [
    ...sections.filter((section) => section !== AGENTS_SECTION),
    ...sections.filter((section) => section === AGENTS_SECTION),
  ]
  return { name: section ?? NO_ACCESS_ROUTE }
}

const getSuperadminRedirect = (routeName: unknown, wizardState?: WizardState) => {
  if (!wizardState) {
    return routeName !== SETUP_PENDING_ROUTE && isSetupRoute(routeName) ? null : SETUP_ROUTE
  }

  if (routeName === NO_ACCESS_ROUTE || routeName === SETUP_PENDING_ROUTE) {
    return wizardState.inProgress ? getCurrentSetupRoute(wizardState) : DASHBOARD_ROUTE
  }
  return getWizardRedirect(routeName, wizardState)
}

export const getRestrictedFallback = (
  routeName: unknown,
  permission: Permission | undefined,
  permissions: readonly Permission[] | undefined,
  wizardState?: WizardState,
  unavailable: readonly Section[] = [],
): NamedRoute | null => {
  if (
    routeName === DASHBOARD_ROUTE.name ||
    isSetupRoute(routeName) ||
    permission === undefined ||
    permissions === undefined ||
    isSuperadmin(permissions) ||
    wizardState === undefined ||
    wizardState.inProgress ||
    canAccess(permissions, permission)
  ) {
    return null
  }
  const fallback = getFirstAllowedRoute(permissions, unavailable)
  return fallback.name === NO_ACCESS_ROUTE ? null : fallback
}

export const getAccessRedirect = (
  routeName: unknown,
  permission: Permission | undefined,
  permissions: readonly Permission[] | undefined,
  wizardState?: WizardState,
  unavailable: readonly Section[] = [],
): NamedRoute | null => {
  if (!permissions) {
    return routeName === NO_ACCESS_ROUTE ? null : { name: NO_ACCESS_ROUTE }
  }

  if (isSuperadmin(permissions)) {
    return getSuperadminRedirect(routeName, wizardState)
  }

  if (!wizardState || wizardState.inProgress) {
    return routeName === SETUP_PENDING_ROUTE ? null : { name: SETUP_PENDING_ROUTE }
  }
  const firstAllowedRoute = getFirstAllowedRoute(permissions, unavailable)

  if (routeName === SETUP_PENDING_ROUTE) {
    return firstAllowedRoute
  }

  if (routeName === NO_ACCESS_ROUTE) {
    return firstAllowedRoute.name === NO_ACCESS_ROUTE ? null : firstAllowedRoute
  }

  if (!permission || canAccess(permissions, permission)) {
    return null
  }
  return getRestrictedFallback(routeName, permission, permissions, wizardState, unavailable)
    ? null
    : firstAllowedRoute
}
