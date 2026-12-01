// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

export const CHART_SERIES_COLORS = [
  'var(--chart-series-1)',
  'var(--chart-series-2)',
  'var(--chart-series-3)',
  'var(--chart-series-4)',
  'var(--chart-series-5)',
  'var(--chart-series-6)',
  'var(--chart-series-7)',
  'var(--chart-series-8)',
]

export const getSeriesColor = (index: number): string =>
  CHART_SERIES_COLORS[index % CHART_SERIES_COLORS.length]

export const toChartNumber = (value: unknown): number => {
  const number = Number(value)

  return Number.isFinite(number) ? number : 0
}

export type ChartSeries = {
  key: string
  label: string
  color: string
  values: number[]
}

export const buildHourlySeries = (
  grouped: Record<string, Record<string, unknown>>,
): { labels: string[]; series: ChartSeries[] } => {
  const names = Object.keys(grouped || {})
  const firstFilled = names.find((name) => Object.keys(grouped[name] || {}).length > 0)
  const labels = firstFilled ? Object.keys(grouped[firstFilled]) : []

  return {
    labels,
    series: names.map((name, index) => ({
      key: name,
      label: name,
      color: getSeriesColor(index),
      values: labels.map((label) => toChartNumber(grouped[name]?.[label])),
    })),
  }
}

export type OutcomeKey = 'answered' | 'failed' | 'invalid'

export const OUTCOME_KEYS: OutcomeKey[] = ['answered', 'failed', 'invalid']

export const buildOutcomeValues = (
  grouped: Record<string, Partial<Record<OutcomeKey, unknown>>>,
  labels: string[],
): Record<OutcomeKey, number[]> => {
  const keys = Object.keys(grouped || {})
  const valueAt = (outcome: OutcomeKey, index: number) =>
    toChartNumber(grouped[keys[index]]?.[outcome])

  return {
    answered: labels.map((_, index) => valueAt('answered', index)),
    failed: labels.map((_, index) => valueAt('failed', index)),
    invalid: labels.map((_, index) => valueAt('invalid', index)),
  }
}

const NICE_STEP_FACTORS = [1, 2, 5, 10]

export const getIntegerTicks = (max: number, maxTicks = 5): number[] => {
  const top = Math.max(1, Math.ceil(max))
  const roughStep = top / Math.max(1, maxTicks - 1)
  const magnitude = 10 ** Math.floor(Math.log10(roughStep))
  const niceStep =
    NICE_STEP_FACTORS.map((factor) => factor * magnitude).find((step) => step >= roughStep) ??
    roughStep
  const step = Math.max(1, Math.round(niceStep))

  return Array.from({ length: Math.ceil(top / step) + 1 }, (_, index) => index * step)
}

export const MIN_TICK_SPACING = 64

export const getMaxTicks = (width: number): number =>
  Math.max(2, Math.floor(width / MIN_TICK_SPACING))

export const getIndexTicks = ([start, end]: IndexDomain, maxTicks: number): number[] => {
  const count = end - start + 1

  if (count <= 0) {
    return []
  }
  const step = Math.max(1, Math.ceil(count / Math.max(1, maxTicks)))

  return Array.from({ length: Math.ceil(count / step) }, (_, index) => start + index * step)
}

export type IndexDomain = [number, number]

export const MIN_ZOOM_POINTS = 3

export const MIN_DRAG_DISTANCE = 6

export const getFullDomain = (count: number): IndexDomain => [0, Math.max(0, count - 1)]

const fitDomain = (start: number, span: number, count: number): IndexDomain => {
  const fitted = Math.min(Math.max(start, 0), count - 1 - span)

  return [fitted, fitted + span]
}

const resizeDomain = (lower: number, upper: number, count: number): IndexDomain | null => {
  const span = Math.max(MIN_ZOOM_POINTS - 1, upper - lower)

  if (span >= count - 1) {
    return null
  }
  const start =
    upper - lower >= MIN_ZOOM_POINTS - 1 ? lower : Math.round((lower + upper - span) / 2)

  return fitDomain(start, span, count)
}

export const getZoomDomain = (from: number, to: number, count: number): IndexDomain | null =>
  resizeDomain(
    Math.max(Math.round(Math.min(from, to)), 0),
    Math.min(Math.round(Math.max(from, to)), count - 1),
    count,
  )

export const scaleZoom = (
  [start, end]: IndexDomain,
  factor: number,
  count: number,
): IndexDomain | null => {
  const center = (start + end) / 2
  const halfSpan = ((end - start) * factor) / 2

  return resizeDomain(Math.round(center - halfSpan), Math.round(center + halfSpan), count)
}

export const panZoom = ([start, end]: IndexDomain, ratio: number, count: number): IndexDomain => {
  const shift = Math.sign(ratio) * Math.max(1, Math.round(Math.abs((end - start) * ratio)))

  return fitDomain(start + shift, end - start, count)
}

export const keepZoom = (zoom: IndexDomain | null, count: number): IndexDomain | null =>
  zoom && zoom[0] < count - 1 && zoom[1] - zoom[0] < count - 1
    ? fitDomain(zoom[0], zoom[1] - zoom[0], count)
    : null

export type OverlapBar = {
  key: string
  label: string
  value: number
  color: string
}

export const getOverlapLayers = (bars: OverlapBar[]): OverlapBar[] =>
  bars
    .map((bar, index) => ({ bar, index }))
    .filter(({ bar }) => bar.value > 0)
    .sort((a, b) => b.bar.value - a.bar.value || b.index - a.index)
    .map(({ bar }) => bar)

export type CategoryBar = {
  key: string
  label: string
  value: number
  color: string
}

export type CategoryRow = {
  key: string
  label: string
  bars: CategoryBar[]
}

export type CategorySlot = {
  position: number
  row: CategoryRow
  bar: CategoryBar
}

export const getCategoryLayout = (
  rows: CategoryRow[],
  groupGap: number,
): { slots: CategorySlot[]; rowCenters: number[]; size: number } => {
  let position = 0
  const slots: CategorySlot[] = []
  const rowCenters: number[] = []

  rows.forEach((row, rowIndex) => {
    if (rowIndex > 0) {
      position += groupGap
    }
    const first = position

    row.bars.forEach((bar) => {
      slots.push({ position, row, bar })
      position += 1
    })
    rowCenters.push(first + (Math.max(row.bars.length, 1) - 1) / 2)
    position = Math.max(position, first + 1)
  })

  return { slots, rowCenters, size: position }
}

export const filterEmptyCategories = <T extends { values: number[] }>(
  types: string[],
  rows: T[],
): number[] =>
  types
    .map((_, index) => index)
    .filter((index) => rows.some((row) => toChartNumber(row.values[index]) > 0))

export const getShare = (value: number, total: number): number =>
  total > 0 ? (toChartNumber(value) / total) * 100 : 0
