//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import { formatPbxDateTime } from './timeZone'

const NOON_UTC = new Date('2026-12-01T12:00:00Z')

describe('formatPbxDateTime', () => {
  it('should format the date and the time in the PBX time zone', () => {
    expect(formatPbxDateTime('Europe/Rome', NOON_UTC, 'it')).toBe('1 dic 2026, 13:00')
    expect(formatPbxDateTime('America/New_York', NOON_UTC, 'en')).toBe('Dec 1, 2026, 7:00 AM')
    expect(formatPbxDateTime('UTC', NOON_UTC, 'en')).toBe('Dec 1, 2026, 12:00 PM')
  })

  it('should follow the PBX time zone across midnight', () => {
    expect(formatPbxDateTime('Asia/Tokyo', new Date('2026-12-01T20:30:00Z'), 'en')).toBe(
      'Dec 2, 2026, 5:30 AM',
    )
  })

  it('should give nothing when the time zone is missing or unknown', () => {
    expect(formatPbxDateTime('', NOON_UTC, 'en')).toBeNull()
    expect(formatPbxDateTime('Mars/Olympus_Mons', NOON_UTC, 'en')).toBeNull()
  })
})
