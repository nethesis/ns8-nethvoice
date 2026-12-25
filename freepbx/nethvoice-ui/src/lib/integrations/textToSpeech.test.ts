//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import {
  getUsagePercent,
  limitToInput,
  parseLimitInput,
  parseTextToSpeechLimits,
} from './textToSpeech'

const raw = (monthly: number | null, user: number | null, characters = 0) => ({
  limits: { monthly_characters: monthly, user_monthly_characters: user },
  usage: { month: '2026-12', characters },
})

describe('parseTextToSpeechLimits', () => {
  it('should map the limits and the usage', () => {
    expect(parseTextToSpeechLimits(raw(50000, 5000, 1234))).toEqual({
      monthlyCharacters: 50000,
      userMonthlyCharacters: 5000,
      month: '2026-12',
      usedCharacters: 1234,
    })
  })

  it('should keep null as no limit', () => {
    const limits = parseTextToSpeechLimits(raw(null, null))
    expect(limits.monthlyCharacters).toBeNull()
    expect(limits.userMonthlyCharacters).toBeNull()
  })

  it('should refuse an invalid answer', () => {
    expect(() => parseTextToSpeechLimits({ limits: {} })).toThrow()
  })
})

describe('parseLimitInput', () => {
  it('should read an empty field as no limit', () => {
    expect(parseLimitInput('  ')).toEqual({ ok: true, limit: null })
  })

  it('should read a whole number', () => {
    expect(parseLimitInput(' 5000 ')).toEqual({ ok: true, limit: 5000 })
  })

  it.each([
    ['50,000', 50000],
    ['50.000', 50000],
    ['50 000', 50000],
    ['1,000,000', 1000000],
  ])('should read %s with the separators of the thousands', (value, limit) => {
    expect(parseLimitInput(value)).toEqual({ ok: true, limit })
  })

  it.each(['abc', '1.5', '-3', '1e3', '1,00', '5.0000'])('should refuse %s', (value) => {
    expect(parseLimitInput(value)).toEqual({ ok: false, issue: 'integrations.ai.limit_invalid' })
  })

  it.each(['0', '100000001'])('should refuse %s out of range', (value) => {
    expect(parseLimitInput(value)).toEqual({
      ok: false,
      issue: 'integrations.ai.limit_out_of_range',
    })
  })
})

describe('limitToInput', () => {
  it('should show no limit as an empty field', () => {
    expect(limitToInput(null)).toBe('')
    expect(limitToInput(1000)).toBe('1000')
  })
})

describe('getUsagePercent', () => {
  it('should be null without a limit of the PBX', () => {
    expect(getUsagePercent(parseTextToSpeechLimits(raw(null, 100, 50)))).toBeNull()
  })

  it('should reach 100 only at the limit', () => {
    expect(getUsagePercent(parseTextToSpeechLimits(raw(1000, null, 999)))).toBe(99)
  })

  it('should stop at 100', () => {
    expect(getUsagePercent(parseTextToSpeechLimits(raw(1000, null, 250)))).toBe(25)
    expect(getUsagePercent(parseTextToSpeechLimits(raw(1000, null, 1500)))).toBe(100)
  })
})
