// Copyright (C) 2024 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { FC, ComponentProps, ReactNode, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { convertToHumanReadable, getQueueStats } from '../../../lib/queueManager'
import {
  CategoryBar,
  CategoryRow,
  filterEmptyCategories,
  getSeriesColor,
  getShare,
  toChartNumber,
} from '../../../lib/chart'

import { faCircleInfo, faUsers } from '@fortawesome/free-solid-svg-icons'
import { EmptyState } from '../../common'
import { CustomThemedTooltip } from '../../common/CustomThemedTooltip'
import { CategoryBarChart } from '../../chart/CategoryBarChart'

export interface SummaryChartProps extends ComponentProps<'div'> {
  selectedQueues: any
}

const FAILURE_TYPES = [
  'failed_inqueue_noagents',
  'failed_withkey',
  'failed_timeout',
  'failed_abandon',
  'failed_full',
  'failed_outqueue_noagents',
]
const WAIT_TYPES = ['min_wait', 'avg_wait', 'max_wait']
const DURATION_TYPES = ['min_duration', 'avg_duration', 'max_duration']

const buildShareRows = (queuesStatus: any, selectedQueues: any, field: string) => {
  const queues = selectedQueues.filter((queueKey: any) => queuesStatus[queueKey])
  const total = queues.reduce(
    (sum: number, queueKey: any) => sum + toChartNumber(queuesStatus[queueKey][field]),
    0,
  )
  const rows: CategoryRow[] = queues.map((queueKey: any) => {
    const queue = queuesStatus[queueKey]
    return {
      key: String(queueKey),
      label: `${queue.queueman}`,
      bars: [
        {
          key: field,
          label: `${queue.queueman}`,
          value: toChartNumber(queue[field]),
          color: 'var(--chart-primary)',
        },
      ],
    }
  })
  return { rows, total }
}

const buildBreakdownRows = (
  queuesStatus: any,
  selectedQueues: any,
  types: string[],
  typeLabels: string[],
) => {
  const queues = selectedQueues
    .filter((queueKey: any) => queuesStatus[queueKey])
    .map((queueKey: any) => ({
      key: String(queueKey),
      label: `${queuesStatus[queueKey].queueman}`,
      values: types.map((type) => toChartNumber(queuesStatus[queueKey][type])),
    }))
  const visibleTypes = filterEmptyCategories(types, queues)
  const legend = visibleTypes.map((typeIndex) => ({
    key: types[typeIndex],
    label: typeLabels[typeIndex],
    color: getSeriesColor(typeIndex),
  }))
  const rows: CategoryRow[] = queues.map((queue: any) => ({
    key: queue.key,
    label: queue.label,
    bars: visibleTypes.map((typeIndex, legendIndex) => ({
      key: types[typeIndex],
      label: legend[legendIndex].label,
      value: queue.values[typeIndex],
      color: legend[legendIndex].color,
    })),
  }))
  return { rows: legend.length ? rows : [], legend }
}

interface SummaryChartCardProps {
  title: string
  tooltipId: string
  tooltipText: string
  tooltipPlace: 'left' | 'right'
  isIconPointer?: boolean
  children: ReactNode
}

const SummaryChartCard: FC<SummaryChartCardProps> = ({
  title,
  tooltipId,
  tooltipText,
  tooltipPlace,
  isIconPointer = true,
  children,
}) => (
  <div className='pt-8'>
    <div className='flex flex-col border-b rounded-lg shadow-md border-gray-200 dark:border-gray-700 bg-cardBackgroud dark:bg-cardBackgroudDark px-5 py-3 sm:mt-1 relative items-center h-auto w-full'>
      <div className='flex items-center'>
        <span className='text-sm font-medium leading-6 text-gray-700 dark:text-gray-100'>
          {title}
        </span>
        <div className='flex items-center'>
          <FontAwesomeIcon
            icon={faCircleInfo}
            className={`h-5 w-5 pl-2 py-2 ${
              isIconPointer ? 'cursor-pointer ' : ''
            }flex items-center`}
            aria-hidden='true'
            data-tooltip-id={tooltipId}
            data-tooltip-content={tooltipText}
          />
          <CustomThemedTooltip id={tooltipId} place={tooltipPlace} />
        </div>
      </div>
      <div className='mt-3 mx-auto h-[20rem] w-full overflow-auto scrollbar-thin scrollbar-thumb-gray-400 dark:scrollbar-thumb-gray-400 scrollbar-thumb-rounded-full scrollbar-thumb-opacity-50 scrollbar-track-gray-200 dark:scrollbar-track-gray-900 scrollbar-track-rounded-full scrollbar-track-opacity-25'>
        {children}
      </div>
    </div>
  </div>
)

export const SummaryChart: FC<SummaryChartProps> = ({ className, selectedQueues }): JSX.Element => {
  const { t } = useTranslation()

  const [firstRenderQueuesStats, setFirstRenderQueuesStats]: any = useState(true)
  const [isLoadedQueuesStats, setLoadedQueuesStats] = useState(false)

  const [queuesStatus, setQueuesStatus] = useState<any>({})

  //get queues status information
  useEffect(() => {
    // Avoid api double calling
    if (firstRenderQueuesStats) {
      setFirstRenderQueuesStats(false)
      return
    }
    async function getQueuesStats() {
      setLoadedQueuesStats(false)
      try {
        //get list of queues from queuesList
        const queuesName = selectedQueues
        //get number of queues
        const queuesLength = queuesName.length
        let status = {} as Record<string, any>

        // Get statuses for each queue
        for (let i = 0; i < queuesLength; i++) {
          const key = queuesName[i]
          const res = await getQueueStats(key)
          status[key] = res
        }
        setQueuesStatus(status)
      } catch (err) {
        console.error(err)
      }
    }
    if (!isLoadedQueuesStats) {
      getQueuesStats()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstRenderQueuesStats, selectedQueues])

  // selected queues alphabetically ordered
  selectedQueues.sort((a: any, b: any) => parseInt(a) - parseInt(b))

  const totalCalls = useMemo(
    () => buildShareRows(queuesStatus, selectedQueues, 'tot'),
    [queuesStatus, selectedQueues],
  )
  const callsBeforeLevel = useMemo(
    () => buildShareRows(queuesStatus, selectedQueues, 'processed_less_sla'),
    [queuesStatus, selectedQueues],
  )
  const failedCalls = useMemo(
    () => buildShareRows(queuesStatus, selectedQueues, 'tot_failed'),
    [queuesStatus, selectedQueues],
  )
  const callBack = useMemo(
    () => buildShareRows(queuesStatus, selectedQueues, 'avg_recall_time'),
    [queuesStatus, selectedQueues],
  )
  const invalidCalls = useMemo(
    () => buildShareRows(queuesStatus, selectedQueues, 'tot_null'),
    [queuesStatus, selectedQueues],
  )
  const failedReasons = useMemo(
    () =>
      buildBreakdownRows(
        queuesStatus,
        selectedQueues,
        FAILURE_TYPES,
        FAILURE_TYPES.map((type) => `${t(`QueueManager.${type}`)}`),
      ),
    [queuesStatus, selectedQueues, t],
  )
  const waitingCalls = useMemo(
    () =>
      buildBreakdownRows(
        queuesStatus,
        selectedQueues,
        WAIT_TYPES,
        WAIT_TYPES.map((type) => `${t(`QueueManager.${type}`)}`),
      ),
    [queuesStatus, selectedQueues, t],
  )
  const durationCalls = useMemo(
    () =>
      buildBreakdownRows(
        queuesStatus,
        selectedQueues,
        DURATION_TYPES,
        DURATION_TYPES.map((type) => `${t(`QueueManager.${type}`)}`),
      ),
    [queuesStatus, selectedQueues, t],
  )

  const renderShareChart = (
    title: string,
    { rows, total }: { rows: CategoryRow[]; total: number },
  ) => (
    <CategoryBarChart
      caption={title}
      title={`${t('QueueManager.Total')}: ${total}`}
      rows={rows}
      formatValue={(bar: CategoryBar) => String(bar.value)}
      describeBar={(bar: CategoryBar) => `${bar.value} (${getShare(bar.value, total).toFixed(2)}%)`}
      slotHeight={36}
      barThickness={20}
    />
  )

  const renderBreakdownChart = (
    title: string,
    { rows, legend }: ReturnType<typeof buildBreakdownRows>,
    isTime: boolean,
  ) => (
    <CategoryBarChart
      caption={title}
      rows={rows}
      legend={legend}
      formatValue={(bar: CategoryBar) =>
        isTime ? convertToHumanReadable(bar.value) : String(bar.value)
      }
      slotHeight={16}
      barThickness={12}
      groupGap={0.75}
    />
  )

  // without a selected queue there is nothing to chart: eight empty cards would be shown
  if (!selectedQueues?.length) {
    return (
      <div className='pt-8'>
        <EmptyState
          title={t('QueueManager.No queue selected') || ''}
          description={t('QueueManager.Select queue') || ''}
          icon={<FontAwesomeIcon icon={faUsers} className='mx-auto h-12 w-12' aria-hidden='true' />}
        />
      </div>
    )
  }

  const shareCharts = [
    {
      key: 'total-calls',
      title: t('QueueManager.Total calls'),
      tooltip: t('QueueManager.SummaryTotalCallChartDescription'),
      place: 'right' as const,
      isIconPointer: false,
      data: totalCalls,
    },
    {
      key: 'answered-before-service',
      title: t('QueueManager.Calls answered before service level'),
      tooltip: t('QueueManager.SummaryAnsweredBeforeServiceChartDescription'),
      place: 'left' as const,
      isIconPointer: false,
      data: callsBeforeLevel,
    },
    {
      key: 'unanswered',
      title: t('QueueManager.Unanswered calls'),
      tooltip: t('QueueManager.SummaryUnansweredChartDescription'),
      place: 'left' as const,
      data: failedCalls,
    },
  ]

  return (
    <>
      {/* Queues summary */}
      <div className='relative'>
        {/* Dashboard queue active section */}
        <div>
          <div className='grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3'>
            {shareCharts.map((chart) => (
              <SummaryChartCard
                key={chart.key}
                title={chart.title}
                tooltipId={`tooltip-summary-${chart.key}`}
                tooltipText={chart.tooltip || ''}
                tooltipPlace={chart.place}
                isIconPointer={chart.isIconPointer}
              >
                {renderShareChart(chart.title, chart.data)}
              </SummaryChartCard>
            ))}

            <SummaryChartCard
              title={t('QueueManager.Reasons for unanswered calls')}
              tooltipId='tooltip-summary-unanswered-for-reasons'
              tooltipText={t('QueueManager.SummaryUnansweredForReasonsChartDescription') || ''}
              tooltipPlace='left'
            >
              {renderBreakdownChart(
                t('QueueManager.Reasons for unanswered calls'),
                failedReasons,
                false,
              )}
            </SummaryChartCard>

            <SummaryChartCard
              title={t('QueueManager.Callback time')}
              tooltipId='tooltip-summary-callback'
              tooltipText={t('QueueManager.Callback time') || ''}
              tooltipPlace='left'
            >
              {renderShareChart(t('QueueManager.Callback time'), callBack)}
            </SummaryChartCard>

            <SummaryChartCard
              title={t('QueueManager.Invalid calls')}
              tooltipId='tooltip-summary-invalid-calls'
              tooltipText={t('QueueManager.SummaryInvalidCallsChartDescription') || ''}
              tooltipPlace='left'
            >
              {renderShareChart(t('QueueManager.Invalid calls'), invalidCalls)}
            </SummaryChartCard>

            <SummaryChartCard
              title={t('QueueManager.Waiting times')}
              tooltipId='tooltip-summary-waiting-times'
              tooltipText={t('QueueManager.SummaryWaitingTimesChartDescription') || ''}
              tooltipPlace='left'
            >
              {renderBreakdownChart(t('QueueManager.Waiting times'), waitingCalls, true)}
            </SummaryChartCard>

            <SummaryChartCard
              title={t('QueueManager.Calls duration')}
              tooltipId='tooltip-summary-calls-duration'
              tooltipText={t('QueueManager.SummaryCallsDurationChartDescription') || ''}
              tooltipPlace='left'
            >
              {renderBreakdownChart(t('QueueManager.Calls duration'), durationCalls, true)}
            </SummaryChartCard>
          </div>
        </div>
      </div>
    </>
  )
}

SummaryChart.displayName = 'SummaryChart'
