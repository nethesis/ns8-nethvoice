//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

export const LIVE = 'gpt-live-1.1'

const RETIRED_MODELS: Record<string, string> = {
  'gpt-live-1': LIVE,
  'gpt-realtime-2': 'gpt-realtime-2.1',
}

export const currentModel = <T extends string | null | undefined>(model: T): T =>
  (typeof model === 'string' ? (RETIRED_MODELS[model] ?? model) : model) as T

export const isLiveModel = (model: string | null | undefined): boolean =>
  currentModel(model) === LIVE
