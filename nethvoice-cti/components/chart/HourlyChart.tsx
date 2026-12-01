// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  FC,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import classNames from 'classnames'
import { VisXYContainer } from '@unovis/react/containers/xy-container'
import { VisLine, type VisLineRef } from '@unovis/react/components/line'
import { VisArea } from '@unovis/react/components/area'
import { VisGroupedBar, type VisGroupedBarRef } from '@unovis/react/components/grouped-bar'
import { VisAxis } from '@unovis/react/components/axis'
import { VisCrosshair } from '@unovis/react/components/crosshair'
import { VisTooltip } from '@unovis/react/components/tooltip'
import { VisPlotband } from '@unovis/react/components/plotband'
import { CurveType } from '@unovis/ts/types/curve'
import { AxisType } from '@unovis/ts/components/axis/types'
import { Button } from '../common'
import { Skeleton } from '../common/Skeleton'
import {
  ChartSeries,
  IndexDomain,
  MIN_DRAG_DISTANCE,
  getFullDomain,
  getIndexTicks,
  getIntegerTicks,
  getMaxTicks,
  getZoomDomain,
  keepZoom,
  panZoom,
  scaleZoom,
} from '../../lib/chart'
import { buildChartTooltip } from './chartTooltip'

const CHART_HEIGHT = 304
const AREA_OPACITY = 0.1
const ZOOM_IN_FACTOR = 0.5
const ZOOM_OUT_FACTOR = 2
const PAN_RATIO = 0.25

type Row = { index: number; label: string; values: number[] }

type Drag = { pointerId: number; startX: number; from: number; to: number; moved: boolean }

type PlotComponent = {
  xScale: { range: () => number[]; invert: (value: number) => number | Date }
  g: { node: () => SVGGElement | null }
}

export interface HourlyChartProps {
  title: string
  labels: string[]
  series: ChartSeries[]
  kind: 'line' | 'bar'
  loading?: boolean
}

export const HourlyChart: FC<HourlyChartProps> = ({ title, labels, series, kind, loading }) => {
  const { t, i18n } = useTranslation()
  const hintId = useId()
  const chartRef = useRef<HTMLDivElement>(null)
  const lineRef = useRef<VisLineRef<Row>>(null)
  const barRef = useRef<VisGroupedBarRef<Row>>(null)

  const [hiddenKeys, setHiddenKeys] = useState<string[]>([])
  const [zoom, setZoom] = useState<IndexDomain | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [width, setWidth] = useState(0)
  const [announcement, setAnnouncement] = useState('')

  const count = labels.length

  useEffect(() => {
    setZoom((current) => keepZoom(current, count))
  }, [count])

  useEffect(() => {
    const element = chartRef.current
    if (!element || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(element)
    return () => observer.disconnect()
  }, [loading, count])

  const visibleSeries = useMemo(
    () => series.filter((item) => !hiddenKeys.includes(item.key)),
    [series, hiddenKeys],
  )

  const domain = zoom ?? getFullDomain(count)

  const rows = useMemo<Row[]>(
    () =>
      labels.map((label, index) => ({
        index,
        label,
        values: visibleSeries.map((item) => item.values[index] ?? 0),
      })),
    [labels, visibleSeries],
  )

  const visibleRows = rows.filter((row) => row.index >= domain[0] && row.index <= domain[1])

  const maxValue = Math.max(0, ...visibleRows.flatMap((row) => row.values))
  const yTicks = getIntegerTicks(maxValue)
  const xTicks = getIndexTicks(domain, getMaxTicks(width))

  const xDomain: [number, number] =
    kind === 'bar' ? [domain[0] - 0.5, domain[1] + 0.5] : [domain[0], domain[1]]

  const yAccessors = visibleSeries.map((_, seriesIndex) => (row: Row) => row.values[seriesIndex])
  const colors = visibleSeries.map((item) => item.color)

  const numberFormat = new Intl.NumberFormat(i18n.language)

  const period = count ? `${labels[domain[0]]} – ${labels[domain[1]]}` : ''

  useEffect(() => {
    setAnnouncement(zoom ? period : '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom])

  const describeRow = (row: Row) =>
    buildChartTooltip(
      row.label,
      visibleSeries.map((item, seriesIndex) => ({
        label: item.label,
        value: numberFormat.format(row.values[seriesIndex] ?? 0),
        color: item.color,
      })),
    )

  const plot = (): PlotComponent | undefined =>
    (kind === 'bar' ? barRef.current?.component : lineRef.current?.component) as
      | PlotComponent
      | undefined

  const indexAt = (clientX: number, clamp: boolean): number | null => {
    const component = plot()
    const matrix = component?.g.node()?.getScreenCTM()

    if (!component || !matrix) {
      return null
    }
    const [left, right] = component.xScale.range()
    const x = (clientX - matrix.e) / matrix.a

    if (!clamp && (x < left || x > right)) {
      return null
    }
    return Number(component.xScale.invert(Math.min(Math.max(x, left), right)))
  }

  const selection = drag?.moved
    ? { from: Math.min(drag.from, drag.to), to: Math.max(drag.from, drag.to) }
    : null

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const index = event.button === 0 ? indexAt(event.clientX, false) : null

    if (index !== null) {
      setDrag({
        pointerId: event.pointerId,
        startX: event.clientX,
        from: index,
        to: index,
        moved: false,
      })
    }
  }

  useEffect(() => {
    if (!drag) {
      return
    }
    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== drag.pointerId) {
        return
      }
      setDrag((current) =>
        current
          ? {
              ...current,
              to: indexAt(event.clientX, true) ?? current.to,
              moved: current.moved || Math.abs(event.clientX - current.startX) >= MIN_DRAG_DISTANCE,
            }
          : current,
      )
    }
    const onUp = (event: PointerEvent) => {
      if (event.pointerId !== drag.pointerId) {
        return
      }
      if (drag.moved) {
        setZoom(getZoomDomain(drag.from, drag.to, count))
      }
      setDrag(null)
    }
    const onCancel = (event: PointerEvent) => {
      if (event.pointerId === drag.pointerId) {
        setDrag(null)
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag, count])

  const resetZoomFromButton = () => {
    setZoom(null)
    chartRef.current?.focus()
  }

  const keyZooms: Record<string, (current: IndexDomain) => IndexDomain | null | undefined> = {
    '+': (current) => scaleZoom(current, ZOOM_IN_FACTOR, count),
    '=': (current) => scaleZoom(current, ZOOM_IN_FACTOR, count),
    '-': (current) => scaleZoom(current, ZOOM_OUT_FACTOR, count),
    _: (current) => scaleZoom(current, ZOOM_OUT_FACTOR, count),
    ArrowLeft: (current) => (zoom ? panZoom(current, -PAN_RATIO, count) : undefined),
    ArrowRight: (current) => (zoom ? panZoom(current, PAN_RATIO, count) : undefined),
    Escape: () => (zoom && !drag ? null : undefined),
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const next =
      event.ctrlKey || event.metaKey || event.altKey ? undefined : keyZooms[event.key]?.(domain)

    if (event.key === 'Escape' && drag) {
      event.preventDefault()
      setDrag(null)
    } else if (next !== undefined) {
      event.preventDefault()
      setZoom(next)
    }
  }

  const toggleSeries = (key: string) =>
    setHiddenKeys((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    )

  if (loading) {
    return <Skeleton variant='rectangular' height={CHART_HEIGHT} className='w-full' />
  }

  if (!count) {
    return (
      <p className='py-6 text-center text-sm text-tertiaryNeutral dark:text-tertiaryNeutralDark'>
        {t('Common.No data to show')}
      </p>
    )
  }

  return (
    <div className='cti-chart flex w-full min-w-0 flex-col gap-3'>
      {zoom && (
        <div className='flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pr-12'>
          <span className='text-sm text-secondaryNeutral dark:text-secondaryNeutralDark'>
            {period}
          </span>
          <Button variant='ghost' size='small' onClick={resetZoomFromButton}>
            {t('Common.Reset zoom')}
          </Button>
        </div>
      )}
      <div className='flex flex-col gap-2'>
        <div
          ref={chartRef}
          role='img'
          tabIndex={0}
          aria-label={`${title}: ${period}`}
          aria-describedby={hintId}
          className='peer w-full cursor-crosshair touch-pan-y select-none rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-primaryRing focus-visible:ring-offset-2 dark:focus-visible:ring-primaryRingDark dark:focus-visible:ring-offset-gray-900'
          onPointerDown={onPointerDown}
          onDoubleClick={() => setZoom(null)}
          onKeyDown={onKeyDown}
        >
          <VisXYContainer<Row>
            height={CHART_HEIGHT}
            xDomain={xDomain}
            yDomain={[0, yTicks[yTicks.length - 1] ?? 1]}
            duration={0}
            aria-hidden='true'
          >
            {kind === 'line' &&
              visibleSeries.map((item, seriesIndex) => (
                <VisArea<Row>
                  key={item.key}
                  data={visibleRows}
                  x={(row) => row.index}
                  y={yAccessors[seriesIndex]}
                  color={item.color}
                  opacity={AREA_OPACITY}
                  curveType={CurveType.MonotoneX}
                />
              ))}
            {kind === 'line' && (
              <VisLine<Row>
                ref={lineRef}
                data={visibleRows}
                x={(row) => row.index}
                y={yAccessors}
                color={colors}
                lineWidth={2}
                curveType={CurveType.MonotoneX}
              />
            )}
            {kind === 'bar' && (
              <VisGroupedBar<Row>
                ref={barRef}
                data={visibleRows}
                x={(row) => row.index}
                y={yAccessors}
                color={colors}
                roundedCorners={4}
                groupPadding={0.2}
                barPadding={0.1}
                groupMaxWidth={72}
                barMinHeight={0}
              />
            )}
            <VisAxis<Row>
              type='x'
              tickValues={xTicks}
              tickFormat={(value) => labels[Number(value)] ?? ''}
              gridLine={false}
              tickLine={false}
            />
            <VisAxis<Row>
              type='y'
              tickValues={yTicks}
              tickFormat={(value) => numberFormat.format(Number(value))}
              domainLine={false}
              tickLine={false}
            />
            <VisCrosshair<Row>
              data={visibleRows}
              x={(row) => row.index}
              y={yAccessors}
              color={colors}
              template={describeRow}
              getCircles={kind === 'bar' ? () => [] : undefined}
              hideWhenFarFromPointer={kind === 'line'}
            />
            <VisTooltip />
            {selection && (
              <VisPlotband axis={AxisType.X} from={selection.from} to={selection.to} duration={0} />
            )}
          </VisXYContainer>
        </div>
        <p
          id={hintId}
          className='sr-only text-sm text-tertiaryNeutral peer-focus-visible:not-sr-only dark:text-tertiaryNeutralDark'
        >
          {t('Common.Chart zoom hint')}
        </p>
        <p className='sr-only' aria-live='polite'>
          {announcement}
        </p>
      </div>
      {series.length > 1 && (
        <ul className='flex flex-wrap items-center justify-center gap-x-4 gap-y-1'>
          {series.map((item) => {
            const isVisible = !hiddenKeys.includes(item.key)
            return (
              <li key={item.key}>
                <button
                  type='button'
                  aria-pressed={isVisible}
                  onClick={() => toggleSeries(item.key)}
                  className={classNames(
                    'flex items-center gap-2 rounded-sm px-1 py-0.5 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-primaryRing dark:focus-visible:ring-primaryRingDark',
                    isVisible
                      ? 'text-secondaryNeutral dark:text-secondaryNeutralDark'
                      : 'text-tertiaryNeutral line-through dark:text-tertiaryNeutralDark',
                  )}
                >
                  <span
                    aria-hidden='true'
                    className={classNames(
                      'h-3 w-3 shrink-0 rounded-sm',
                      !isVisible && 'opacity-40',
                    )}
                    style={{ backgroundColor: item.color }}
                  />
                  {item.label}
                </button>
              </li>
            )
          })}
        </ul>
      )}
      <table className='sr-only'>
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope='col'>{t('QueueManager.Hour')}</th>
            {series.map((item) => (
              <th key={item.key} scope='col'>
                {item.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {labels.map((label, index) => (
            <tr key={`${label}-${index}`}>
              <th scope='row'>{label}</th>
              {series.map((item) => (
                <td key={item.key}>{numberFormat.format(item.values[index] ?? 0)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

HourlyChart.displayName = 'HourlyChart'
