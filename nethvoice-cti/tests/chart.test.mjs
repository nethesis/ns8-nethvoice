// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildHourlySeries,
  buildOutcomeValues,
  filterEmptyCategories,
  getCategoryLayout,
  getIndexTicks,
  getIntegerTicks,
  getOverlapLayers,
  getSeriesColor,
  getShare,
  getZoomDomain,
  keepZoom,
  panZoom,
  scaleZoom,
} from '../lib/chart.ts'

test('hourly series take the hours of the first queue with data and keep the queue order', () => {
  const { labels, series } = buildHourlySeries({
    Empty: {},
    Sales: { '09:00': 2, '10:00': '3' },
    Support: { '09:00': 1 },
  })

  assert.deepEqual(labels, ['09:00', '10:00'])
  assert.deepEqual(
    series.map((item) => [item.label, item.values]),
    [
      ['Empty', [0, 0]],
      ['Sales', [2, 3]],
      ['Support', [1, 0]],
    ],
  )
  assert.equal(series[1].color, getSeriesColor(1))
})

test('hourly series without any data have no hours instead of failing', () => {
  assert.deepEqual(buildHourlySeries({ Sales: {} }), {
    labels: [],
    series: [{ key: 'Sales', label: 'Sales', color: getSeriesColor(0), values: [] }],
  })
  assert.deepEqual(buildHourlySeries({}).labels, [])
})

test('series colors follow a fixed order and wrap after the palette', () => {
  assert.equal(getSeriesColor(0), 'var(--chart-series-1)')
  assert.equal(getSeriesColor(7), 'var(--chart-series-8)')
  assert.equal(getSeriesColor(8), 'var(--chart-series-1)')
})

test('outcome values are read by position against the hourly labels', () => {
  const grouped = {
    '09:00': { answered: 4, failed: 1, invalid: 0 },
    '10:00': { answered: 2, failed: 0, invalid: 3 },
  }

  assert.deepEqual(buildOutcomeValues(grouped, ['09:00', '10:00', '11:00']), {
    answered: [4, 2, 0],
    failed: [1, 0, 0],
    invalid: [0, 3, 0],
  })
})

test('integer ticks start at zero and reach the maximum', () => {
  assert.deepEqual(getIntegerTicks(0), [0, 1])
  assert.deepEqual(getIntegerTicks(7), [0, 2, 4, 6, 8])
  assert.deepEqual(getIntegerTicks(23), [0, 10, 20, 30])
})

test('hour ticks thin out to the available width', () => {
  assert.deepEqual(getIndexTicks([0, 5], 10), [0, 1, 2, 3, 4, 5])
  assert.deepEqual(getIndexTicks([0, 23], 6), [0, 4, 8, 12, 16, 20])
  assert.deepEqual(getIndexTicks([4, 9], 3), [4, 6, 8])
})

test('a drag zooms on the selected hours, in either direction', () => {
  assert.deepEqual(getZoomDomain(3.2, 8.7, 24), [3, 9])
  assert.deepEqual(getZoomDomain(8.7, 3.2, 24), [3, 9])
})

test('a short drag widens to the minimum span and stays inside the data', () => {
  assert.deepEqual(getZoomDomain(5, 5.4, 24), [4, 6])
  assert.deepEqual(getZoomDomain(0, 0.2, 24), [0, 2])
  assert.deepEqual(getZoomDomain(23, 22.9, 24), [21, 23])
})

test('a drag over the whole range or on too few hours does not zoom', () => {
  assert.equal(getZoomDomain(0, 23, 24), null)
  assert.equal(getZoomDomain(0, 1, 3), null)
})

test('keyboard zoom halves and doubles the span around the center', () => {
  assert.deepEqual(scaleZoom([0, 23], 0.5, 24), [6, 17])
  assert.deepEqual(scaleZoom([6, 17], 0.5, 24), [9, 14])
  assert.deepEqual(scaleZoom([9, 14], 2, 24), [7, 17])
  assert.deepEqual(scaleZoom([6, 17], 2, 24), [1, 23])
  assert.equal(scaleZoom([1, 23], 2, 24), null)
})

test('panning moves by at least one hour and stops at the edges', () => {
  assert.deepEqual(panZoom([6, 10], 0.25, 24), [7, 11])
  assert.deepEqual(panZoom([6, 10], -0.25, 24), [5, 9])
  assert.deepEqual(panZoom([0, 4], -0.25, 24), [0, 4])
  assert.deepEqual(panZoom([19, 23], 0.25, 24), [19, 23])
})

test('a zoom is kept when the data changes only if it still fits', () => {
  assert.deepEqual(keepZoom([18, 22], 20), [15, 19])
  assert.deepEqual(keepZoom([2, 5], 24), [2, 5])
  assert.equal(keepZoom([2, 5], 4), null)
  assert.equal(keepZoom(null, 24), null)
})

test('overlapping bars are drawn from the longest so none is hidden, zeros skipped', () => {
  const bars = [
    { key: 'min', label: 'Minimum', value: 10, color: 'a' },
    { key: 'avg', label: 'Average', value: 0, color: 'b' },
    { key: 'max', label: 'Maximum', value: 40, color: 'c' },
    { key: 'other', label: 'Other', value: 25, color: 'd' },
  ]

  assert.deepEqual(
    getOverlapLayers(bars).map((bar) => bar.key),
    ['max', 'other', 'min'],
  )
})

test('category rows get one slot per bar with a gap between groups', () => {
  const bar = (key) => ({ key, label: key, value: 1, color: 'a' })
  const { slots, rowCenters, size } = getCategoryLayout(
    [
      { key: 'q1', label: 'Sales', bars: [bar('a'), bar('b'), bar('c')] },
      { key: 'q2', label: 'Support', bars: [bar('a'), bar('b'), bar('c')] },
    ],
    0.5,
  )

  assert.deepEqual(
    slots.map((slot) => slot.position),
    [0, 1, 2, 3.5, 4.5, 5.5],
  )
  assert.deepEqual(rowCenters, [1, 4.5])
  assert.equal(size, 6.5)
})

test('categories without values in any queue are left out', () => {
  const rows = [{ values: [0, 2, 0] }, { values: [0, 0, 0] }, { values: [0, 1, 0] }]

  assert.deepEqual(filterEmptyCategories(['a', 'b', 'c'], rows), [1])
})

test('the share of a total is zero when the total is zero', () => {
  assert.equal(getShare(1, 4), 25)
  assert.equal(getShare(0, 0), 0)
})
