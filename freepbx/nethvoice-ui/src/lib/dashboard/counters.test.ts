//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api/client'
import { getDashboardCounter, parseCount } from './counters'

vi.mock('@/lib/api/v2', () => ({ apiV2: {}, unwrap: vi.fn() }))

vi.mock('@/lib/api/client', () => ({ api: { GET: vi.fn() } }))

describe('parseCount', () => {
  it('should accept a non-negative integer', () => {
    expect(parseCount(4)).toBe(4)
    expect(parseCount(0)).toBe(0)
  })

  it('should reject anything else', () => {
    expect(() => parseCount('4')).toThrow()
    expect(() => parseCount(-1)).toThrow()
    expect(() => parseCount(undefined)).toThrow()
  })
})

describe('getDashboardCounter', () => {
  it('should count the trunks', async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: 3, response: new Response() })

    await expect(getDashboardCounter('trunks')).resolves.toBe(3)
    expect(api.GET).toHaveBeenCalledWith('/trunks/count', { signal: undefined })
  })
})
