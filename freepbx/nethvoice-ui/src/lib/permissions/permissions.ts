//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { api } from '@/lib/api/client'
import {
  getCurrentSetupRoute,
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

export type Me = { username: string; permissions: Permission[]; readOnly: Section[] }

export const NO_ACCESS_ROUTE = 'no-access'

export const SETUP_PENDING_ROUTE = 'setup-pending'

const DASHBOARD_ROUTE: NamedRoute = { name: 'dashboard' }

const SETUP_ROUTE: NamedRoute = { name: 'setup' }

const PERMISSIONS: readonly string[] = [SUPERADMIN, ...SECTIONS]

const isPermission = (value: string): value is Permission => PERMISSIONS.includes(value)

const isSection = (value: string): value is Section =>
  (SECTIONS as readonly string[]).includes(value)

const MeSchema = v.object({
  username: v.string(),
  permissions: v.array(v.string()),
  read_only: v.optional(v.array(v.string()), []),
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
  }
}

export const getMe = async (signal?: AbortSignal): Promise<Me> => {
  const { data } = await api.GET('/me', { signal })
  return parseMe(data)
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
  return permission && !canAccess(permissions, permission) ? firstAllowedRoute : null
}

export const isDeniedSectionRedirect = (
  routeName: unknown,
  permission: Permission | undefined,
  permissions: readonly Permission[] | undefined,
  wizardState?: WizardState,
): boolean =>
  routeName !== DASHBOARD_ROUTE.name &&
  permission !== undefined &&
  permissions !== undefined &&
  !isSuperadmin(permissions) &&
  wizardState !== undefined &&
  !wizardState.inProgress &&
  !canAccess(permissions, permission) &&
  getAllowedSections(permissions).length > 0
