//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { apiV2, unwrap } from '@/lib/api/v2'
import { LEGACY_NOT_STARTED_STEP } from '@/lib/setup/steps'

export const WIZARD_STATE_KEY = 'wizardState'

const SetupStateSchema = v.object({
  step: v.nullable(v.pipe(v.number(), v.integer())),
  in_progress: v.boolean(),
})

export type WizardState = {
  inProgress: boolean
  legacyStep: number
}

export const parseWizardState = (raw: unknown): WizardState => {
  const { step, in_progress } = v.parse(SetupStateSchema, raw)

  return {
    inProgress: in_progress,
    legacyStep: step ?? LEGACY_NOT_STARTED_STEP,
  }
}

export const getWizardState = async (): Promise<WizardState> =>
  parseWizardState(unwrap(await apiV2.GET('/setup')).setup)

export const saveWizardStep = async (legacyStep: number): Promise<void> => {
  await apiV2.PUT('/setup', { body: { step: legacyStep } })
}

export const completeWizard = async (): Promise<void> => {
  await apiV2.POST('/setup/complete')
}
