//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { beforeEach, describe, expect, it } from 'vitest'
import {
  CHECK_CACHE_STORAGE_KEY,
  clearCachedChecks,
  forgetCachedCheck,
  readCachedCheck,
  writeCachedCheck,
} from './checkCache'

describe('checkCache', () => {
  beforeEach(() => {
    sessionStorage.clear()
  })

  it('returns a result of the same user and signature until it expires', () => {
    writeCachedCheck('admin', 'db:1', 'sig', 'connected', 1000)

    expect(readCachedCheck('admin', 'db:1', 'sig', 500, 1499)).toBe('connected')
    expect(readCachedCheck('admin', 'db:1', 'sig', 500, 1500)).toBeUndefined()
    expect(readCachedCheck('admin', 'db:1', 'other', 500, 1100)).toBeUndefined()
    expect(readCachedCheck('other', 'db:1', 'sig', 500, 1100)).toBeUndefined()
    expect(readCachedCheck('admin', 'db:2', 'sig', 500, 1100)).toBeUndefined()
  })

  it('keeps the results of one user only', () => {
    writeCachedCheck('admin', 'db:1', 'sig', 'connected', 1000)
    writeCachedCheck('other', 'db:2', 'sig', 'notConnected', 1000)

    expect(readCachedCheck('admin', 'db:1', 'sig', 500, 1100)).toBeUndefined()
    expect(readCachedCheck('other', 'db:2', 'sig', 500, 1100)).toBe('notConnected')
  })

  it('forgets one result or all of them', () => {
    writeCachedCheck('admin', 'db:1', 'sig', 'connected', 1000)
    writeCachedCheck('admin', 'db:2', 'sig', 'connected', 1000)

    forgetCachedCheck('admin', 'db:1')
    expect(readCachedCheck('admin', 'db:1', 'sig', 500, 1100)).toBeUndefined()
    expect(readCachedCheck('admin', 'db:2', 'sig', 500, 1100)).toBe('connected')

    clearCachedChecks()
    expect(sessionStorage.getItem(CHECK_CACHE_STORAGE_KEY)).toBeNull()
  })

  it('ignores a damaged storage and an anonymous user', () => {
    sessionStorage.setItem(CHECK_CACHE_STORAGE_KEY, '{not json')
    expect(readCachedCheck('admin', 'db:1', 'sig', 500, 1100)).toBeUndefined()

    writeCachedCheck('', 'db:1', 'sig', 'connected', 1000)
    expect(readCachedCheck('', 'db:1', 'sig', 500, 1100)).toBeUndefined()
    expect(sessionStorage.getItem(CHECK_CACHE_STORAGE_KEY)).toBe('{not json')
  })
})
