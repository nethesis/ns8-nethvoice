//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import {
  canAccess,
  canWrite,
  getAccessRedirect,
  getAllowedSections,
  getFirstAllowedRoute,
  getRestrictedFallback,
  getTwoFactorSetupRoute,
  isReadOnlyAdmin,
  isSuperadmin,
  parseMe,
  type Permission,
} from './permissions'

const superadmin: Permission[] = ['superadmin']
const dashboardOnly: Permission[] = ['dashboard']
const trunksAndRoutes: Permission[] = ['routes', 'trunks']
const nothing: Permission[] = []
const agentsOnly: Permission[] = ['agents']
const agentsAndIntegrations: Permission[] = ['integrations', 'agents']

const completed = { inProgress: false, legacyStep: 13 }
const atVoipTrunks = { inProgress: true, legacyStep: 3 }

describe('parseMe', () => {
  it('should keep the known permissions only', () => {
    expect(
      parseMe({ username: 'alice', permissions: ['dashboard', 'reports', 'superadmin'] }),
    ).toMatchObject({ username: 'alice', permissions: ['dashboard', 'superadmin'], readOnly: [] })
  })

  it('should ignore the settings section, which no longer exists', () => {
    expect(parseMe({ username: 'alice', permissions: ['settings', 'users'] })).toMatchObject({
      username: 'alice',
      permissions: ['users'],
      readOnly: [],
    })
  })

  it('should keep the read-only sections that are granted', () => {
    expect(
      parseMe({
        username: 'alice',
        permissions: ['users', 'phones'],
        read_only: ['phones', 'trunks', 'superadmin', 'reports'],
      }),
    ).toMatchObject({ username: 'alice', permissions: ['users', 'phones'], readOnly: ['phones'] })
  })

  it('should never make superadmin read-only', () => {
    expect(
      parseMe({ username: 'alice', permissions: ['superadmin'], read_only: ['users'] }).readOnly,
    ).toEqual([])
  })

  it('should read the administrator and the two-factor flags', () => {
    expect(
      parseMe({
        username: 'admin',
        permissions: ['superadmin'],
        read_only: [],
        administrator: true,
        two_factor_required: true,
        two_factor_setup_required: true,
      }),
    ).toMatchObject({ administrator: true, twoFactorRequired: true, twoFactorSetupRequired: true })
    expect(parseMe({ username: 'alice', permissions: ['users'] })).toMatchObject({
      administrator: false,
      twoFactorRequired: false,
      twoFactorSetupRequired: false,
    })
  })

  it('should read whether the FreePBX GUI may be opened, never by default', () => {
    expect(
      parseMe({ username: 'alice', permissions: ['users'], freepbx_access: true }).freepbxAccess,
    ).toBe(true)
    expect(parseMe({ username: 'admin', permissions: ['superadmin'] }).freepbxAccess).toBe(false)
  })

  it('should reject a malformed answer', () => {
    expect(() => parseMe({ username: 'alice' })).toThrow()
    expect(() => parseMe(null)).toThrow()
  })
})

describe('canWrite', () => {
  it('should refuse writing to a read-only section', () => {
    expect(canWrite(['users', 'phones'], ['phones'], 'users')).toBe(true)
    expect(canWrite(['users', 'phones'], ['phones'], 'phones')).toBe(false)
    expect(canWrite(['users'], [], 'trunks')).toBe(false)
    expect(canWrite(['superadmin'], [], 'trunks')).toBe(true)
  })
})

describe('isReadOnlyAdmin', () => {
  it('should be true only when every granted section is read-only', () => {
    expect(isReadOnlyAdmin(['users', 'phones'], ['users', 'phones'])).toBe(true)
    expect(isReadOnlyAdmin(['users', 'phones'], ['phones'])).toBe(false)
    expect(isReadOnlyAdmin(['superadmin'], [])).toBe(false)
    expect(isReadOnlyAdmin([], [])).toBe(false)
  })
})

describe('canAccess', () => {
  it('should grant everything to superadmin', () => {
    expect(isSuperadmin(superadmin)).toBe(true)
    expect(canAccess(superadmin, 'trunks')).toBe(true)
    expect(canAccess(superadmin, 'superadmin')).toBe(true)
    expect(getAllowedSections(superadmin)).toEqual([
      'dashboard',
      'users',
      'trunks',
      'routes',
      'phones',
      'agents',
      'integrations',
    ])
  })

  it('should grant only the listed sections', () => {
    expect(isSuperadmin(dashboardOnly)).toBe(false)
    expect(canAccess(dashboardOnly, 'dashboard')).toBe(true)
    expect(canAccess(dashboardOnly, 'trunks')).toBe(false)
    expect(canAccess(dashboardOnly, 'superadmin')).toBe(false)
  })

  it('should follow the menu order for the first allowed section', () => {
    expect(getAllowedSections(trunksAndRoutes)).toEqual(['trunks', 'routes'])
    expect(getFirstAllowedRoute(trunksAndRoutes)).toEqual({ name: 'trunks' })
    expect(getFirstAllowedRoute(nothing)).toEqual({ name: 'no-access' })
  })

  it('should open the voice agents last, and never when they are unavailable', () => {
    expect(getAllowedSections(agentsAndIntegrations)).toEqual(['agents', 'integrations'])
    expect(getFirstAllowedRoute(agentsAndIntegrations)).toEqual({ name: 'integrations' })
    expect(getFirstAllowedRoute(agentsOnly)).toEqual({ name: 'agents' })
    expect(getFirstAllowedRoute(agentsOnly, ['agents'])).toEqual({ name: 'no-access' })
    expect(getFirstAllowedRoute(agentsAndIntegrations, ['agents'])).toEqual({
      name: 'integrations',
    })
  })
})

describe('getAccessRedirect', () => {
  it('should leave superadmin to the setup guard', () => {
    expect(getAccessRedirect('trunks', 'trunks', superadmin, completed)).toBeNull()
    expect(getAccessRedirect('trunks', 'trunks', superadmin, atVoipTrunks)).toEqual({
      name: 'setup-trunks',
    })
    expect(getAccessRedirect('setup', 'superadmin', superadmin, completed)).toEqual({
      name: 'dashboard',
    })
  })

  it('should move superadmin away from the restricted pages', () => {
    expect(getAccessRedirect('no-access', undefined, superadmin, completed)).toEqual({
      name: 'dashboard',
    })
    expect(getAccessRedirect('setup-pending', undefined, superadmin, atVoipTrunks)).toEqual({
      name: 'setup-trunks',
    })
  })

  it('should send superadmin to the setup when the wizard state is unknown', () => {
    expect(getAccessRedirect('setup', 'superadmin', superadmin, undefined)).toBeNull()
    expect(getAccessRedirect('setup-users', 'superadmin', superadmin, undefined)).toBeNull()
    expect(getAccessRedirect('dashboard', 'dashboard', superadmin, undefined)).toEqual({
      name: 'setup',
    })
    expect(getAccessRedirect('trunks', 'trunks', superadmin)).toEqual({ name: 'setup' })
    expect(getAccessRedirect('setup-pending', undefined, superadmin, undefined)).toEqual({
      name: 'setup',
    })
    expect(getAccessRedirect('no-access', undefined, superadmin, undefined)).toEqual({
      name: 'setup',
    })
  })

  it('should send a restricted administrator to the waiting page when the wizard state is unknown', () => {
    expect(getAccessRedirect('dashboard', 'dashboard', dashboardOnly, undefined)).toEqual({
      name: 'setup-pending',
    })
    expect(getAccessRedirect('no-access', undefined, nothing, undefined)).toEqual({
      name: 'setup-pending',
    })
    expect(getAccessRedirect('setup-pending', undefined, dashboardOnly, undefined)).toBeNull()
  })

  it('should keep a forbidden section open to show the restricted page', () => {
    expect(getAccessRedirect('trunks', 'trunks', dashboardOnly, completed)).toBeNull()
    expect(getAccessRedirect('admin-control', 'superadmin', trunksAndRoutes, completed)).toBeNull()
    expect(getAccessRedirect('routes', 'routes', trunksAndRoutes, completed)).toBeNull()
  })

  it('should redirect the default page to the first allowed section', () => {
    expect(getAccessRedirect('dashboard', 'dashboard', trunksAndRoutes, completed)).toEqual({
      name: 'trunks',
    })
  })

  it('should redirect a forbidden section when no other section can be opened', () => {
    expect(getAccessRedirect('trunks', 'trunks', agentsOnly, completed, ['agents'])).toEqual({
      name: 'no-access',
    })
  })

  it('should keep pages without a section open', () => {
    expect(getAccessRedirect('not-found', undefined, dashboardOnly, completed)).toBeNull()
  })

  it('should keep the setup reserved to superadmin', () => {
    expect(getAccessRedirect('setup-users', 'superadmin', dashboardOnly, completed)).toEqual({
      name: 'dashboard',
    })
  })

  it('should block a restricted administrator while the setup is not completed', () => {
    expect(getAccessRedirect('dashboard', 'dashboard', dashboardOnly, atVoipTrunks)).toEqual({
      name: 'setup-pending',
    })
    expect(getAccessRedirect('setup', 'superadmin', dashboardOnly, atVoipTrunks)).toEqual({
      name: 'setup-pending',
    })
    expect(getAccessRedirect('setup-pending', undefined, dashboardOnly, atVoipTrunks)).toBeNull()
    expect(getAccessRedirect('setup-pending', undefined, dashboardOnly, completed)).toEqual({
      name: 'dashboard',
    })
  })

  it('should show the no access page when no section is allowed', () => {
    expect(getAccessRedirect('dashboard', 'dashboard', nothing, completed)).toEqual({
      name: 'no-access',
    })
    expect(getAccessRedirect('no-access', undefined, nothing, completed)).toBeNull()
    expect(getAccessRedirect('no-access', undefined, dashboardOnly, completed)).toEqual({
      name: 'dashboard',
    })
  })

  it('should not send an administrator back to the unavailable voice agents', () => {
    expect(getAccessRedirect('dashboard', 'dashboard', agentsOnly, completed)).toEqual({
      name: 'agents',
    })
    expect(getAccessRedirect('dashboard', 'dashboard', agentsOnly, completed, ['agents'])).toEqual({
      name: 'no-access',
    })
    expect(getAccessRedirect('no-access', undefined, agentsOnly, completed, ['agents'])).toBeNull()
    expect(getAccessRedirect('agents', 'agents', agentsOnly, completed, ['agents'])).toBeNull()
  })

  it('should fail closed when the permissions cannot be loaded', () => {
    expect(getAccessRedirect('dashboard', 'dashboard', undefined, completed)).toEqual({
      name: 'no-access',
    })
    expect(getAccessRedirect('no-access', undefined, undefined, completed)).toBeNull()
  })
})

describe('getRestrictedFallback', () => {
  it('should lead from a forbidden section to the first allowed one', () => {
    expect(getRestrictedFallback('trunks', 'trunks', dashboardOnly, completed)).toEqual({
      name: 'dashboard',
    })
    expect(getRestrictedFallback('phones', 'phones', trunksAndRoutes, completed)).toEqual({
      name: 'trunks',
    })
    expect(
      getRestrictedFallback('admin-control', 'superadmin', trunksAndRoutes, completed),
    ).toEqual({ name: 'trunks' })
    expect(
      getRestrictedFallback('trunks', 'trunks', agentsAndIntegrations, completed, ['agents']),
    ).toEqual({ name: 'integrations' })
  })

  it('should not restrict the allowed sections nor the pages without a section', () => {
    expect(getRestrictedFallback('routes', 'routes', trunksAndRoutes, completed)).toBeNull()
    expect(getRestrictedFallback('not-found', undefined, dashboardOnly, completed)).toBeNull()
    expect(getRestrictedFallback('account', undefined, dashboardOnly, completed)).toBeNull()
    expect(getRestrictedFallback('trunks', 'trunks', superadmin, completed)).toBeNull()
  })

  it('should leave the default page and the setup to the redirects', () => {
    expect(getRestrictedFallback('dashboard', 'dashboard', trunksAndRoutes, completed)).toBeNull()
    expect(getRestrictedFallback('setup', 'superadmin', dashboardOnly, completed)).toBeNull()
    expect(getRestrictedFallback('setup-users', 'superadmin', dashboardOnly, completed)).toBeNull()
    expect(
      getRestrictedFallback('setup-inbound-routes-editor', 'superadmin', dashboardOnly, completed),
    ).toBeNull()
  })

  it('should leave the redirects to the pages that explain them', () => {
    expect(getRestrictedFallback('trunks', 'trunks', dashboardOnly, atVoipTrunks)).toBeNull()
    expect(getRestrictedFallback('trunks', 'trunks', dashboardOnly, undefined)).toBeNull()
    expect(getRestrictedFallback('trunks', 'trunks', nothing, completed)).toBeNull()
    expect(getRestrictedFallback('trunks', 'trunks', undefined, completed)).toBeNull()
    expect(getRestrictedFallback('trunks', 'trunks', agentsOnly, completed, ['agents'])).toBeNull()
  })
})

describe('getTwoFactorSetupRoute', () => {
  it('keeps the requested page to open after the enrollment', () => {
    expect(getTwoFactorSetupRoute({ name: 'phones', fullPath: '/phones/models?q=1' })).toEqual({
      name: 'two-factor-setup',
      query: { redirect: '/phones/models?q=1' },
    })
  })

  it('does not keep the pages that are no destination of their own', () => {
    for (const name of ['dashboard', 'no-access', 'setup-pending', 'two-factor-setup', 'login']) {
      expect(getTwoFactorSetupRoute({ name, fullPath: `/${name}` })).toEqual({
        name: 'two-factor-setup',
        query: {},
      })
    }
  })
})
