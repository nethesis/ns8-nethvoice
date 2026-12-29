//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import { byNumber, byText, sortRows, useTableSort } from './useTableSort'

type Row = { name: string; count: number | null }

const ROWS: Row[] = [
  { name: 'line 10', count: 2 },
  { name: 'line 2', count: null },
  { name: 'Line 1', count: 2 },
]

const COMPARATORS = {
  name: byText((row: Row) => row.name),
  count: byNumber((row: Row) => row.count),
}

describe('sortRows', () => {
  it('should sort text naturally, ignoring case', () => {
    expect(sortRows(ROWS, 'name', false, COMPARATORS, 'name').map((row) => row.name)).toEqual([
      'Line 1',
      'line 2',
      'line 10',
    ])
  })

  it('should reverse the order when descending', () => {
    expect(sortRows(ROWS, 'name', true, COMPARATORS, 'name').map((row) => row.name)).toEqual([
      'line 10',
      'line 2',
      'Line 1',
    ])
  })

  it('should break ties with the fallback key and count missing numbers as zero', () => {
    expect(sortRows(ROWS, 'count', false, COMPARATORS, 'name').map((row) => row.name)).toEqual([
      'line 2',
      'Line 1',
      'line 10',
    ])
  })

  it('should keep the order of the rows without a key', () => {
    expect(sortRows(ROWS, undefined, true, COMPARATORS, 'name')).toEqual(ROWS)
  })

  it('should not change the rows it receives', () => {
    const rows = [...ROWS]

    sortRows(rows, 'name', false, COMPARATORS, 'name')
    expect(rows).toEqual(ROWS)
  })
})

describe('useTableSort', () => {
  it('should accept only known keys and reset to the defaults', () => {
    const sort = useTableSort(['name', 'count'] as const, 'name', true)

    sort.setSortKey('count')
    sort.setSortDescending(false)
    expect([sort.sortKey.value, sort.sortDescending.value]).toEqual(['count', false])

    sort.onSort({ key: 'unknown', descending: false })
    expect(sort.sortKey.value).toBe('name')

    sort.setSortKey('count')
    sort.resetSort()
    expect([sort.sortKey.value, sort.sortDescending.value]).toEqual(['name', true])
  })
})
