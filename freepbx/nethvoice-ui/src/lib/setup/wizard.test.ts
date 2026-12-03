//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiV2 } from '@/lib/api/v2'
import { completeWizard, getWizardState, parseWizardState, saveWizardStep } from './wizard'

vi.mock('@/lib/api/v2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/v2')>()),
  apiV2: { GET: vi.fn(), PUT: vi.fn(), POST: vi.fn() },
}))

const envelope = (data: unknown) => ({ data: { code: 200, message: 'ok', data } })

describe('parseWizardState', () => {
  it('should consider a setup that never started as a wizard to start', () => {
    expect(parseWizardState({ step: null, in_progress: true })).toEqual({
      inProgress: true,
      legacyStep: -1,
    })
  })

  it('should read a wizard started at the first step', () => {
    expect(parseWizardState({ step: 0, in_progress: true })).toEqual({
      inProgress: true,
      legacyStep: 0,
    })
  })

  it('should read a wizard in progress', () => {
    expect(parseWizardState({ step: 3, in_progress: true })).toEqual({
      inProgress: true,
      legacyStep: 3,
    })
  })

  it('should read a completed wizard', () => {
    expect(parseWizardState({ step: 13, in_progress: false })).toEqual({
      inProgress: false,
      legacyStep: 13,
    })
  })

  it('should reject the rows of the v1 route', () => {
    expect(() => parseWizardState([{ step: 1, status: 'true' }])).toThrow()
    expect(() => parseWizardState({ step: '1', in_progress: true })).toThrow()
  })
})

describe('setup state calls', () => {
  beforeEach(() => {
    vi.mocked(apiV2.GET).mockReset()
    vi.mocked(apiV2.PUT)
      .mockReset()
      .mockResolvedValue(envelope(null) as never)
    vi.mocked(apiV2.POST)
      .mockReset()
      .mockResolvedValue(envelope(null) as never)
  })

  it('should read the setup state of v2', async () => {
    vi.mocked(apiV2.GET).mockResolvedValue(
      envelope({ setup: { step: 4, in_progress: true } }) as never,
    )

    await expect(getWizardState()).resolves.toEqual({ inProgress: true, legacyStep: 4 })
    expect(apiV2.GET).toHaveBeenCalledWith('/setup')
  })

  it('should save a step without completing the setup', async () => {
    await saveWizardStep(5)

    expect(apiV2.PUT).toHaveBeenCalledWith('/setup', { body: { step: 5 } })
    expect(apiV2.POST).not.toHaveBeenCalled()
  })

  it('should complete the setup with its own action', async () => {
    await completeWizard()

    expect(apiV2.POST).toHaveBeenCalledWith('/setup/complete')
    expect(apiV2.PUT).not.toHaveBeenCalled()
  })
})
