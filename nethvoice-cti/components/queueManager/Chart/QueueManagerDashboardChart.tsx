// Copyright (C) 2024 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { FC, ComponentProps, ReactNode, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  initTopSparklineChartsData,
  initHourlyChartsDataPerQueues,
  groupDataByHour,
  groupDataByHourLineChart,
  groupDataByHourLineCallsChart,
} from '../../../lib/queueManager'
import { ChartSeries, buildHourlySeries, buildOutcomeValues } from '../../../lib/chart'
import { HourlyChart } from '../../chart/HourlyChart'
import { Button } from '../../common'

import { faExpand } from '@fortawesome/free-solid-svg-icons'

export interface QueueManagerDashboardChartProps extends ComponentProps<'div'> {
  isLoadedQueuesHistory: any
  queuesHistory: any
  queuesList: any
  isLoadedQueues: any
}

interface ZoomableChartCardProps {
  title: string
  isZoomed: boolean
  onZoom: () => void
  className: string
  cardHeightClassName: string
  chartClassName: string
  children: ReactNode
}

const ZoomableChartCard: FC<ZoomableChartCardProps> = ({
  title,
  isZoomed,
  onZoom,
  className,
  cardHeightClassName,
  chartClassName,
  children,
}) => (
  <div className={`${className} ${isZoomed ? 'col-span-2' : 'col-span-1'}`}>
    <h2 className='text-base ml-4 font-semibold mb-4'>{title}</h2>

    <div
      className={`border-b rounded-md shadow-md bg-cardBackgroud dark:bg-cardBackgroudDark border-gray-200 dark:border-gray-700 px-4 py-5 sm:px-6 mt-1 relative w-full ${cardHeightClassName}`}
    >
      <div className='flex space-x-3 min-h-96'>
        <div className={chartClassName}>{children}</div>
      </div>
      <div className='absolute top-2 right-2 pt-3 pr-3'>
        <Button
          className='h-10 w-10 flex items-center justify-center rounded-md'
          variant='white'
          onClick={onZoom}
        >
          <FontAwesomeIcon
            icon={faExpand}
            className='h-6 w-6 cursor-pointer text-gray-500 dark:text-gray-400'
            aria-hidden='true'
          />
        </Button>
      </div>
    </div>
  </div>
)

export const QueueManagerDashboardChart: FC<QueueManagerDashboardChartProps> = ({
  className,
  isLoadedQueuesHistory,
  queuesHistory,
  queuesList,
  isLoadedQueues,
}): JSX.Element => {
  const { t } = useTranslation()

  const [seriesOutcome, setSeriesOutcome] = useState<ChartSeries[]>([])

  const [labelsCallsHour, setLabelsCallsHour] = useState<string[]>([])
  const [seriesCallsHour, setSeriesCallsHour] = useState<ChartSeries[]>([])

  const [labelsIncomingCallsHour, setLabelsIncomingCallsHour] = useState<string[]>([])
  const [seriesIncomingCallsHour, setSeriesIncomingCallsHour] = useState<ChartSeries[]>([])

  const [labelsFailedCallsHour, setLabelsFailedCallsHour] = useState<string[]>([])
  const [seriesFailedCallsHour, setSeriesFailedCallsHour] = useState<ChartSeries[]>([])

  //zoom sections
  const [zoomedCardIndices, setZoomedCardIndices] = useState<number[]>([])

  const handleZoom = (index: number) => {
    if (zoomedCardIndices.includes(index)) {
      // Remove index if the card is already zoomed
      setZoomedCardIndices(zoomedCardIndices.filter((i) => i !== index))
    } else {
      // Add index if the card is not zoomed
      setZoomedCardIndices([...zoomedCardIndices, index])
    }
  }

  const [dashboardData, setDashboardData] = useState<any>(0)

  //Get start hours for graphs

  const extractStartHour = (totalizedData: any) => {
    let beginTime = 0
    for (var h in totalizedData.total) {
      if (totalizedData.total[h].value > 0) {
        beginTime = new Date(totalizedData.total[h].fullDate).getTime() - 3600000

        setDashboardData(beginTime)
        break
      }
    }

    for (var c in totalizedData) {
      for (var h in totalizedData[c]) {
        if (new Date(totalizedData[c][h].fullDate).getTime() < beginTime) {
          delete totalizedData[c][h]
        }
      }
    }

    return totalizedData
  }

  useEffect(() => {
    if (isLoadedQueuesHistory && queuesHistory && queuesList) {
      let totalChartsData = initTopSparklineChartsData(queuesHistory)
      extractStartHour(totalChartsData)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoadedQueuesHistory, queuesHistory, queuesList, isLoadedQueues])

  useEffect(() => {
    if (isLoadedQueuesHistory && queuesHistory && queuesList && dashboardData !== 0) {
      let hourlydistribution = initHourlyChartsDataPerQueues(
        queuesHistory,
        dashboardData,
        queuesList,
      )

      const callsHour = buildHourlySeries(groupDataByHourLineChart(hourlydistribution?.lineTotal))
      setLabelsCallsHour(callsHour.labels)
      setSeriesCallsHour(callsHour.series)

      creationBarChart(hourlydistribution?.stackedBarComparison, callsHour.labels)

      const incomingCallsHour = buildHourlySeries(
        groupDataByHourLineCallsChart(hourlydistribution?.stacked),
      )
      setLabelsIncomingCallsHour(incomingCallsHour.labels)
      setSeriesIncomingCallsHour(incomingCallsHour.series)

      const failedCallsHour = buildHourlySeries(
        groupDataByHourLineChart(hourlydistribution?.lineFailed),
      )
      setLabelsFailedCallsHour(failedCallsHour.labels)
      setSeriesFailedCallsHour(failedCallsHour.series)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dashboardData, isLoadedQueuesHistory, queuesHistory, queuesList])

  const creationBarChart = (chartValue: any, labels: string[]) => {
    const outcomes = buildOutcomeValues(groupDataByHour(chartValue), labels)

    setSeriesOutcome([
      {
        key: 'answered',
        label: t('QueueManager.Answered'),
        color: 'var(--chart-answered)',
        values: outcomes.answered,
      },
      {
        key: 'failed',
        label: t('QueueManager.Failed'),
        color: 'var(--chart-failed)',
        values: outcomes.failed,
      },
      {
        key: 'invalid',
        label: t('QueueManager.Invalid'),
        color: 'var(--chart-invalid)',
        values: outcomes.invalid,
      },
    ])
  }

  const isLoadingCharts = !isLoadedQueuesHistory

  return (
    <>
      <div className='grid grid-cols-1 gap-4 sm:grid-cols-1 lg:grid-cols-2'>
        <ZoomableChartCard
          title={t('QueueManager.Hourly distribution of incoming calls')}
          isZoomed={zoomedCardIndices.includes(0)}
          onZoom={() => handleZoom(0)}
          className='pt-8'
          cardHeightClassName='min-h-full'
          chartClassName='min-w-0 flex-1 '
        >
          <HourlyChart
            kind='line'
            title={t('QueueManager.Hourly distribution of incoming calls')}
            labels={labelsCallsHour}
            series={seriesCallsHour}
            loading={isLoadingCharts}
          />
        </ZoomableChartCard>

        <ZoomableChartCard
          title={t('QueueManager.Hourly distribution of call results')}
          isZoomed={zoomedCardIndices.includes(1)}
          onZoom={() => handleZoom(1)}
          className={`pt-8${zoomedCardIndices.includes(0) ? ' mt-4' : ''}`}
          cardHeightClassName='h-full'
          chartClassName='flex-1 w-full'
        >
          <HourlyChart
            kind='bar'
            title={t('QueueManager.Hourly distribution of call results')}
            labels={labelsCallsHour}
            series={seriesOutcome}
            loading={isLoadingCharts}
          />
        </ZoomableChartCard>

        <ZoomableChartCard
          title={t('QueueManager.Hourly distribution of calls answered')}
          isZoomed={zoomedCardIndices.includes(2)}
          onZoom={() => handleZoom(2)}
          className='pt-12'
          cardHeightClassName='h-full'
          chartClassName='min-w-0 flex-1 '
        >
          <HourlyChart
            kind='line'
            title={t('QueueManager.Hourly distribution of calls answered')}
            labels={labelsIncomingCallsHour}
            series={seriesIncomingCallsHour}
            loading={isLoadingCharts}
          />
        </ZoomableChartCard>

        <ZoomableChartCard
          title={t('QueueManager.Hourly distribution of not answered calls')}
          isZoomed={zoomedCardIndices.includes(3)}
          onZoom={() => handleZoom(3)}
          className='pt-12'
          cardHeightClassName='h-full'
          chartClassName='min-w-0 flex-1 '
        >
          <HourlyChart
            kind='line'
            title={t('QueueManager.Hourly distribution of not answered calls')}
            labels={labelsFailedCallsHour}
            series={seriesFailedCallsHour}
            loading={isLoadingCharts}
          />
        </ZoomableChartCard>
      </div>
    </>
  )
}

QueueManagerDashboardChart.displayName = 'QueueManagerDashboardChart'
