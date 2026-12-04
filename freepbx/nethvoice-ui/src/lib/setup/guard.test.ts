//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import {
  getCurrentSetupRoute,
  getInternalRedirect,
  getLegacyStepToSave,
  getPreviousLegacyStepToSave,
  getSetupStepIdOfRoute,
  getWizardRedirect,
  isSetupRoute,
  SETUP_INBOUND_ROUTE_EDITOR_ROUTE,
} from './guard'

const completed = { inProgress: false, legacyStep: 13 }
const neverStarted = { inProgress: true, legacyStep: -1 }
const atSystem = { inProgress: true, legacyStep: 0 }
const atPhysicalTrunks = { inProgress: true, legacyStep: 2 }
const atVoipTrunks = { inProgress: true, legacyStep: 3 }

describe('isSetupRoute', () => {
  it('should recognize the welcome page and the steps', () => {
    expect(isSetupRoute('setup')).toBe(true)
    expect(isSetupRoute('setup-users')).toBe(true)
    expect(isSetupRoute('account')).toBe(false)
    expect(isSetupRoute(undefined)).toBe(false)
  })
})

describe('getSetupStepIdOfRoute', () => {
  it('should map the step routes and their child routes to the step', () => {
    expect(getSetupStepIdOfRoute('setup-users')).toBe('users')
    expect(getSetupStepIdOfRoute('setup-inbound-routes')).toBe('inbound-routes')
    expect(getSetupStepIdOfRoute(SETUP_INBOUND_ROUTE_EDITOR_ROUTE)).toBe('inbound-routes')
  })

  it('should ignore the welcome page and the other pages', () => {
    expect(getSetupStepIdOfRoute('setup')).toBeNull()
    expect(getSetupStepIdOfRoute('setup-pending')).toBeNull()
    expect(getSetupStepIdOfRoute('visual-plan')).toBeNull()
    expect(getSetupStepIdOfRoute('constructor')).toBeNull()
    expect(getSetupStepIdOfRoute(undefined)).toBeNull()
  })
})

describe('getCurrentSetupRoute', () => {
  it('should open the welcome page when no step was saved', () => {
    expect(getCurrentSetupRoute(neverStarted)).toEqual({ name: 'setup' })
  })

  it('should open the first step once the setup was started', () => {
    expect(getCurrentSetupRoute(atSystem)).toEqual({ name: 'setup-system' })
    expect(getWizardRedirect('dashboard', atSystem)).toEqual({ name: 'setup-system' })
    expect(getWizardRedirect('setup-users', atSystem)).toEqual({ name: 'setup-system' })
  })

  it('should open the saved step', () => {
    expect(getCurrentSetupRoute(atVoipTrunks)).toEqual({ name: 'setup-trunks' })
    expect(getCurrentSetupRoute(atPhysicalTrunks)).toEqual({ name: 'setup-trunks' })
    expect(getCurrentSetupRoute({ inProgress: true, legacyStep: 12 })).toEqual({
      name: 'setup-summary',
    })
  })
})

describe('getWizardRedirect', () => {
  it('should keep a completed wizard away from the setup', () => {
    expect(getWizardRedirect('setup', completed)).toEqual({ name: 'dashboard' })
    expect(getWizardRedirect('setup-summary', completed)).toEqual({ name: 'dashboard' })
    expect(getWizardRedirect('users', completed)).toBeNull()
  })

  it('should send the app pages to the saved step while the wizard is in progress', () => {
    expect(getWizardRedirect('dashboard', atVoipTrunks)).toEqual({ name: 'setup-trunks' })
    expect(getWizardRedirect('account', neverStarted)).toEqual({ name: 'setup' })
    expect(getWizardRedirect('not-found', atVoipTrunks)).toEqual({ name: 'setup-trunks' })
  })

  it('should allow the trunks step to an installation saved on either legacy trunks step', () => {
    expect(getWizardRedirect('setup-trunks', atPhysicalTrunks)).toBeNull()
    expect(getWizardRedirect('setup-inbound-routes', atPhysicalTrunks)).toEqual({
      name: 'setup-trunks',
    })
    expect(getWizardRedirect('setup-inbound-routes', atVoipTrunks)).toEqual({
      name: 'setup-trunks',
    })
  })

  it('should allow the reached step and the previous ones', () => {
    expect(getWizardRedirect('setup', atVoipTrunks)).toBeNull()
    expect(getWizardRedirect('setup-system', atVoipTrunks)).toBeNull()
    expect(getWizardRedirect('setup-trunks', atVoipTrunks)).toBeNull()
    expect(getWizardRedirect('setup-system', neverStarted)).toBeNull()
  })

  it('should keep the inbound route editor on the inbound routes step', () => {
    const atInboundRoutes = { inProgress: true, legacyStep: 4 }

    expect(getWizardRedirect(SETUP_INBOUND_ROUTE_EDITOR_ROUTE, atInboundRoutes)).toBeNull()
    expect(
      getWizardRedirect(SETUP_INBOUND_ROUTE_EDITOR_ROUTE, { inProgress: true, legacyStep: 5 }),
    ).toBeNull()
    expect(getWizardRedirect(SETUP_INBOUND_ROUTE_EDITOR_ROUTE, atVoipTrunks)).toEqual({
      name: 'setup-trunks',
    })
    expect(getWizardRedirect(SETUP_INBOUND_ROUTE_EDITOR_ROUTE, completed)).toEqual({
      name: 'dashboard',
    })
  })

  it('should not skip ahead of the saved step', () => {
    expect(getWizardRedirect('setup-outbound-routes', atVoipTrunks)).toEqual({
      name: 'setup-trunks',
    })
    expect(getWizardRedirect('setup-summary', atVoipTrunks)).toEqual({
      name: 'setup-trunks',
    })
    expect(getWizardRedirect('setup-users', neverStarted)).toEqual({ name: 'setup' })
  })
})

describe('getLegacyStepToSave', () => {
  it('should never move the saved step back', () => {
    expect(getLegacyStepToSave(1, atVoipTrunks)).toBe(3)
    expect(getLegacyStepToSave(2, atVoipTrunks)).toBe(3)
    expect(getLegacyStepToSave(4, atVoipTrunks)).toBe(4)
  })

  it('should never save a step after the summary while the wizard is in progress', () => {
    expect(getLegacyStepToSave(2, { inProgress: true, legacyStep: 13 })).toBe(12)
    expect(getLegacyStepToSave(12, { inProgress: true, legacyStep: 13 })).toBe(12)
    expect(getLegacyStepToSave(13, atVoipTrunks)).toBe(12)
  })

  it('should save the next step when the state is unknown or completed', () => {
    expect(getLegacyStepToSave(1)).toBe(1)
    expect(getLegacyStepToSave(1, completed)).toBe(1)
  })
})

describe('getPreviousLegacyStepToSave', () => {
  it('should save the step before the current one', () => {
    expect(getPreviousLegacyStepToSave('users')).toBe(0)
    expect(getPreviousLegacyStepToSave('trunks')).toBe(1)
    expect(getPreviousLegacyStepToSave('inbound-routes')).toBe(2)
    expect(getPreviousLegacyStepToSave('outbound-routes')).toBe(4)
    expect(getPreviousLegacyStepToSave('summary')).toBe(5)
  })

  it('should save the setup as not started when leaving the first step for the welcome page', () => {
    expect(getPreviousLegacyStepToSave('system')).toBe(-1)
  })
})

describe('getInternalRedirect', () => {
  it('should accept an internal path', () => {
    expect(getInternalRedirect('/settings')).toBe('/settings')
    expect(getInternalRedirect('/trunks/voip?x=1')).toBe('/trunks/voip?x=1')
  })

  it('should reject external, malformed and login paths', () => {
    expect(getInternalRedirect('//evil.example.com')).toBeNull()
    expect(getInternalRedirect('/\\evil.example.com')).toBeNull()
    expect(getInternalRedirect('https://evil.example.com')).toBeNull()
    expect(getInternalRedirect('/login?redirect=/settings')).toBeNull()
    expect(getInternalRedirect(['/settings'])).toBeNull()
    expect(getInternalRedirect(undefined)).toBeNull()
  })
})
