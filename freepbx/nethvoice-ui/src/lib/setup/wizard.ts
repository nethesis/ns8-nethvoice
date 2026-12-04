//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { apiV2, unwrap } from '@/lib/api/v2'
import { LEGACY_NOT_STARTED_STEP } from '@/lib/setup/steps'

export const WIZARD_STATE_KEY = 'wizardState'

const SetupStateSchema = v.object({
  step: v.nullable(v.pipe(v.number(), v.integer())),
  in_progress: v.boolean(),
  country: v.nullish(v.string(), null),
})

export type WizardState = {
  inProgress: boolean
  legacyStep: number
  country?: string
}

export const parseWizardState = (raw: unknown): WizardState => {
  const { step, in_progress, country } = v.parse(SetupStateSchema, raw)

  return {
    inProgress: in_progress,
    legacyStep: step ?? LEGACY_NOT_STARTED_STEP,
    country: country ?? '',
  }
}

export const getWizardState = async (): Promise<WizardState> =>
  parseWizardState(unwrap(await apiV2.GET('/setup')).setup)

export const saveWizardStep = async (legacyStep: number): Promise<void> => {
  await apiV2.PUT('/setup', {
    body: { step: legacyStep === LEGACY_NOT_STARTED_STEP ? null : legacyStep },
  })
}

export const saveSetupCountry = async (country: string): Promise<void> => {
  await apiV2.PUT('/setup/country', { body: { country } })
}

export const completeWizard = async (): Promise<void> => {
  await apiV2.POST('/setup/complete')
}
