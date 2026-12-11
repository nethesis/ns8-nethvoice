//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { reactive } from 'vue'

export const REJECTED_CREDENTIAL_CODES = [
  'provider_credentials_rejected',
  'provider_permission_denied',
  'provider_project_unverified',
  'provider_credentials_unavailable',
]

export const isCredentialRejection = (code: string) => REJECTED_CREDENTIAL_CODES.includes(code)

export type ProviderCheck =
  'ok' | 'checking' | 'rejected' | 'unreachable' | 'model_unavailable' | 'voice_unavailable'

export type ProviderCheckInput = {
  models: 'pending' | 'success' | 'error'
  modelsError?: string
  source?: string
  modelAvailable: boolean
  voices: 'none' | 'pending' | 'success' | 'error'
  voiceAvailable: boolean
}

export function providerCheck(input: ProviderCheckInput): ProviderCheck {
  if (input.models === 'error')
    return isCredentialRejection(input.modelsError ?? '') ? 'rejected' : 'unreachable'
  if (input.models === 'pending') return 'checking'
  if (!input.modelAvailable) return 'model_unavailable'
  if (input.voices === 'error') return 'unreachable'
  if (input.voices === 'pending') return 'checking'
  if (!input.voiceAvailable) return 'voice_unavailable'
  if (input.source === 'adapter_catalog') return 'unreachable'
  return 'ok'
}

const rejected = reactive(new Map<string, number>())

export function markCredentialRejected(trunk: { binding_id: string; revision: number }) {
  rejected.set(trunk.binding_id, trunk.revision)
}

export function clearCredentialRejected(bindingId: string) {
  rejected.delete(bindingId)
}

export const credentialRejected = (trunk: { binding_id: string; revision: number }) =>
  rejected.get(trunk.binding_id) === trunk.revision
