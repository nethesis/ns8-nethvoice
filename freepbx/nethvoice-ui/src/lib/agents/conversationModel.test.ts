//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import { currentModel, isLiveModel, LIVE } from './conversationModel'

const FS_MODULE = 'node:fs'
const CONTRACT =
  '../../../../var/www/html/freepbx/rest/lib/agents/contracts/provider-models-v2.json'
const testUrl = import.meta.url
const { readFileSync } = (await import(/* @vite-ignore */ FS_MODULE)) as {
  readFileSync: (path: URL, encoding: 'utf8') => string
}

const contract = JSON.parse(readFileSync(new URL(CONTRACT, testUrl), 'utf8')).openai as {
  aliases: Record<string, string>
  models: { id: string; adapter: string }[]
}

describe('currentModel', () => {
  it('maps the retired models to their current ids and keeps the others', () => {
    expect(currentModel('gpt-live-1')).toBe('gpt-live-1.1')
    expect(currentModel('gpt-realtime-2')).toBe('gpt-realtime-2.1')
    expect(currentModel('gpt-realtime-1.5')).toBe('gpt-realtime-1.5')
    expect(currentModel('provider-default')).toBe('provider-default')
    expect(currentModel(null)).toBeNull()
    expect(currentModel(undefined)).toBeUndefined()
  })

  it('follows the aliases and the Live model of the provider catalog', () => {
    for (const [retired, current] of Object.entries(contract.aliases)) {
      expect(currentModel(retired)).toBe(current)
    }
    expect(
      contract.models.filter((model) => model.adapter === 'live').map((model) => model.id),
    ).toEqual([LIVE])
  })
})

describe('isLiveModel', () => {
  it('recognizes the Live model by its current or retired id', () => {
    expect(isLiveModel('gpt-live-1.1')).toBe(true)
    expect(isLiveModel('gpt-live-1')).toBe(true)
    expect(isLiveModel('gpt-realtime-2.1')).toBe(false)
    expect(isLiveModel(null)).toBe(false)
  })
})
