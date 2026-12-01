// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { FC } from 'react'
import { VisXYContainer } from '@unovis/react/containers/xy-container'
import { VisStackedBar } from '@unovis/react/components/stacked-bar'
import { VisTooltip } from '@unovis/react/components/tooltip'
import { StackedBar } from '@unovis/ts/components/stacked-bar'
import { Orientation } from '@unovis/ts/types/position'
import { OverlapBar, getOverlapLayers } from '../../lib/chart'
import { buildChartTooltip } from './chartTooltip'

const BAR_THICKNESS = 16

type Datum = { position: number; bar: OverlapBar }

const toDatum = (record: Datum | { datum: Datum }): Datum =>
  'bar' in record ? record : record.datum

export interface OverlapBarChartProps {
  title: string
  bars: OverlapBar[]
  formatValue: (value: number) => string
}

export const OverlapBarChart: FC<OverlapBarChartProps> = ({ title, bars, formatValue }) => {
  const layers = getOverlapLayers(bars)
  const max = layers[0]?.value || 1

  const tooltipTriggers = {
    [StackedBar.selectors.bar]: (record: Datum | { datum: Datum }) => {
      const { bar } = toDatum(record)
      return buildChartTooltip('', [
        { label: bar.label, value: formatValue(bar.value), color: bar.color },
      ])
    },
  }

  return (
    <figure className='cti-chart flex w-full flex-col gap-2 py-2'>
      <figcaption className='text-center text-base font-medium text-secondaryNeutral dark:text-secondaryNeutralDark'>
        {title}
      </figcaption>
      <div aria-hidden='true' className='cti-chart-overlap w-full'>
        <VisXYContainer<Datum>
          height={BAR_THICKNESS + 4}
          xDomain={[0, max]}
          yDomain={[-0.5, 0.5]}
          margin={{ top: 2, bottom: 2, left: 0, right: 2 }}
          autoMargin={false}
          duration={0}
          aria-hidden='true'
        >
          {layers.map((bar) => (
            <VisStackedBar<Datum>
              key={bar.key}
              data={[{ position: 0, bar }]}
              x={(datum) => datum.position}
              y={(datum) => datum.bar.value}
              color={(datum) => datum.bar.color}
              orientation={Orientation.Horizontal}
              barWidth={BAR_THICKNESS}
              roundedCorners={4}
            />
          ))}
          <VisTooltip triggers={tooltipTriggers} />
        </VisXYContainer>
      </div>
      <ul className='flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm'>
        {bars.map((bar) => (
          <li key={bar.key} className='flex items-center gap-2'>
            <span
              aria-hidden='true'
              className='h-3 w-3 shrink-0 rounded-full'
              style={{ backgroundColor: bar.color }}
            />
            <span className='text-secondaryNeutral dark:text-secondaryNeutralDark'>
              {bar.label}
            </span>
            <span className='font-medium text-primaryNeutral dark:text-primaryNeutralDark'>
              {formatValue(bar.value)}
            </span>
          </li>
        ))}
      </ul>
    </figure>
  )
}

OverlapBarChart.displayName = 'OverlapBarChart'
