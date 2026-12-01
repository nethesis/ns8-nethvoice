// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { FC, ReactNode, useId } from 'react'
import { VisXYContainer } from '@unovis/react/containers/xy-container'
import { VisStackedBar } from '@unovis/react/components/stacked-bar'
import { VisTooltip } from '@unovis/react/components/tooltip'
import { StackedBar } from '@unovis/ts/components/stacked-bar'
import { Orientation } from '@unovis/ts/types/position'
import { CategoryBar, CategoryRow, getCategoryLayout } from '../../lib/chart'
import { CustomThemedTooltip } from '../common/CustomThemedTooltip'
import { buildChartTooltip } from './chartTooltip'

type Datum = { position: number; row: CategoryRow; bar: CategoryBar }

const toDatum = (record: Datum | { datum: Datum }): Datum =>
  'bar' in record && 'row' in record ? record : (record as { datum: Datum }).datum

export type CategoryLegendItem = { key: string; label: string; color: string }

export interface CategoryBarChartProps {
  caption: string
  title?: ReactNode
  rows: CategoryRow[]
  formatValue: (bar: CategoryBar) => string
  describeBar?: (bar: CategoryBar, row: CategoryRow) => string
  slotHeight: number
  barThickness: number
  groupGap?: number
  legend?: CategoryLegendItem[]
}

export const CategoryBarChart: FC<CategoryBarChartProps> = ({
  caption,
  title,
  rows,
  formatValue,
  describeBar,
  slotHeight,
  barThickness,
  groupGap = 0,
  legend,
}) => {
  const tooltipId = `tooltip-chart-${useId()}`
  const { slots, rowCenters, size } = getCategoryLayout(rows, groupGap)
  const data: Datum[] = slots.map((slot) => ({ ...slot, position: size - 1 - slot.position }))
  const offset = (position: number) => ({ top: `${(position + 0.5) * slotHeight}px` })
  const max = Math.max(0, ...slots.map((slot) => slot.bar.value)) || 1
  const isGrouped = rows.some((row) => row.bars.length > 1)

  const tooltipTriggers = {
    [StackedBar.selectors.bar]: (record: Datum | { datum: Datum }) => {
      const { bar, row } = toDatum(record)
      return buildChartTooltip(isGrouped ? row.label : '', [
        {
          label: isGrouped ? bar.label : row.label,
          value: describeBar ? describeBar(bar, row) : formatValue(bar),
          color: bar.color,
        },
      ])
    },
  }

  return (
    <figure className='cti-chart flex w-full flex-col gap-2'>
      {title && (
        <figcaption className='text-center text-base font-medium text-secondaryNeutral dark:text-secondaryNeutralDark'>
          {title}
        </figcaption>
      )}
      {legend && legend.length > 0 && (
        <ul className='flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm'>
          {legend.map((item) => (
            <li key={item.key} className='flex items-center gap-2'>
              <span
                aria-hidden='true'
                className='h-3 w-3 shrink-0 rounded-full'
                style={{ backgroundColor: item.color }}
              />
              <span className='text-secondaryNeutral dark:text-secondaryNeutralDark'>
                {item.label}
              </span>
            </li>
          ))}
        </ul>
      )}
      {size > 0 && (
        <div aria-hidden='true' className='flex w-full gap-3'>
          <div className='relative max-w-40 shrink-0' style={{ height: size * slotHeight }}>
            <div className='invisible h-0 overflow-hidden'>
              {rows.map((row) => (
                <span key={row.key} className='block truncate text-sm'>
                  {row.label}
                </span>
              ))}
            </div>
            {rows.map((row, index) => (
              <span
                key={row.key}
                className='absolute right-0 block max-w-full -translate-y-1/2 truncate text-right text-sm text-secondaryNeutral dark:text-secondaryNeutralDark'
                style={offset(rowCenters[index])}
                data-tooltip-id={tooltipId}
                data-tooltip-content={row.label}
              >
                {row.label}
              </span>
            ))}
          </div>
          <div className='min-w-0 flex-1'>
            <VisXYContainer<Datum>
              height={size * slotHeight}
              xDomain={[0, max]}
              yDomain={[-0.5, size - 0.5]}
              margin={{ top: 0, bottom: 0, left: 0, right: 0 }}
              autoMargin={false}
              duration={0}
              aria-hidden='true'
            >
              <VisStackedBar<Datum>
                data={data}
                x={(datum) => datum.position}
                y={(datum) => datum.bar.value}
                color={(datum) => datum.bar.color}
                orientation={Orientation.Horizontal}
                barWidth={barThickness}
                roundedCorners={4}
              />
              <VisTooltip triggers={tooltipTriggers} />
            </VisXYContainer>
          </div>
          <div className='relative shrink-0' style={{ height: size * slotHeight }}>
            <div className='invisible h-0 overflow-hidden'>
              {slots.map((slot) => (
                <span
                  key={`${slot.row.key}-${slot.bar.key}`}
                  className={`block whitespace-nowrap font-medium ${
                    isGrouped ? 'text-xs' : 'text-sm'
                  }`}
                >
                  {formatValue(slot.bar)}
                </span>
              ))}
            </div>
            {slots.map((slot) => (
              <span
                key={`${slot.row.key}-${slot.bar.key}`}
                className={`absolute right-0 block -translate-y-1/2 whitespace-nowrap text-right font-medium tabular-nums text-primaryNeutral dark:text-primaryNeutralDark ${
                  isGrouped ? 'text-xs' : 'text-sm'
                }`}
                style={offset(slot.position)}
              >
                {formatValue(slot.bar)}
              </span>
            ))}
          </div>
          <CustomThemedTooltip id={tooltipId} place='top' />
        </div>
      )}
      <table className='sr-only'>
        <caption>{caption}</caption>
        <tbody>
          {rows.flatMap((row) =>
            row.bars.map((bar) => (
              <tr key={`${row.key}-${bar.key}`}>
                <th scope='row'>{isGrouped ? `${row.label}, ${bar.label}` : row.label}</th>
                <td>{describeBar ? describeBar(bar, row) : formatValue(bar)}</td>
              </tr>
            )),
          )}
        </tbody>
      </table>
    </figure>
  )
}

CategoryBarChart.displayName = 'CategoryBarChart'
