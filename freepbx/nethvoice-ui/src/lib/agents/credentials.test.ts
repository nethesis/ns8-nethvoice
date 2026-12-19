//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import {
  clearCredentialRejected,
  credentialRejected,
  markCredentialRejected,
  providerCheck,
  type ProviderCheckInput,
} from './credentials'

const loaded: ProviderCheckInput = {
  models: 'success',
  source: 'provider_api',
  modelAvailable: true,
  voices: 'none',
  voiceAvailable: true,
}

describe('providerCheck', () => {
  it('accepts a model and a voice the provider offers', () => {
    expect(providerCheck(loaded)).toBe('ok')
  })

  it('tells a rejected key from a provider that cannot be reached', () => {
    for (const code of [
      'provider_credentials_rejected',
      'provider_permission_denied',
      'provider_project_unverified',
      'provider_credentials_unavailable',
    ]) {
      expect(providerCheck({ ...loaded, models: 'error', modelsError: code })).toBe('rejected')
    }
    expect(
      providerCheck({ ...loaded, models: 'error', modelsError: 'provider_catalog_unavailable' }),
    ).toBe('unreachable')
    expect(providerCheck({ ...loaded, models: 'error', modelsError: 'request_failed' })).toBe(
      'unreachable',
    )
    expect(providerCheck({ ...loaded, source: 'adapter_catalog' })).toBe('unreachable')
  })

  it('reports the model before the voice', () => {
    expect(providerCheck({ ...loaded, modelAvailable: false, voiceAvailable: false })).toBe(
      'model_unavailable',
    )
    expect(providerCheck({ ...loaded, voiceAvailable: false })).toBe('voice_unavailable')
  })

  it('waits for the models and the voices of the provider', () => {
    expect(providerCheck({ ...loaded, models: 'pending' })).toBe('checking')
    expect(providerCheck({ ...loaded, voices: 'pending' })).toBe('checking')
    expect(providerCheck({ ...loaded, voices: 'error' })).toBe('unreachable')
  })
})

describe('rejected credentials', () => {
  it('remembers a rejected key until the trunk changes or passes a test', () => {
    const trunk = { binding_id: 'trunk_a', revision: 2 }

    expect(credentialRejected(trunk)).toBe(false)
    markCredentialRejected(trunk)
    expect(credentialRejected(trunk)).toBe(true)
    expect(credentialRejected({ ...trunk, revision: 3 })).toBe(false)
    expect(credentialRejected({ ...trunk, binding_id: 'trunk_b' })).toBe(false)
    clearCredentialRejected('trunk_a')
    expect(credentialRejected(trunk)).toBe(false)
  })
})
