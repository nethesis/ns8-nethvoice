// Copyright (C) 2025 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { FC, ComponentProps, useState, useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, InlineNotification } from '../../common'
import { Pagination } from '../../common/Pagination'
import { isEmpty, debounce } from 'lodash'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  DEFAULT_CALLS_REFRESH_INTERVAL,
  getCallIcon,
  openShowQueueCallDrawer,
  PAGE_SIZE,
  retrieveAndFilterQueueCalls,
} from '../../../lib/queueManager'
import {
  faDownload,
  faAngleRight,
  faMagnifyingGlass,
  faPhone,
} from '@fortawesome/free-solid-svg-icons'
import classNames from 'classnames'
import { formatDateLoc } from '../../../lib/dateTime'
import { DEFAULT_CALLS_SORT_ORDER, getQueuesCallsLoadPeriod } from '../../../lib/queuesLib'
import { NotManagedCallsFilter } from './NotManagedCallsFilter'
import { useSelector } from 'react-redux'
import { RootState } from '../../../store'
import { loadPreference } from '../../../lib/storage'
import Link from 'next/link'
import { CallsDate } from '../../history/CallsDate'
import { Table } from '../../common/Table'

export interface NotManagedCallsProps extends ComponentProps<'div'> {}

export const NotManagedCalls: FC<NotManagedCallsProps> = ({ className }): JSX.Element => {
  const { t } = useTranslation()
  const [calls, setCalls]: any = useState({})
  const [isCallsLoaded, setCallsLoaded]: any = useState(false)
  const [callsError, setCallsError] = useState('')
  const [pageNum, setPageNum]: any = useState(1)
  const [pageSize, setPageSize]: any = useState(PAGE_SIZE)
  const [firstRender, setFirstRender]: any = useState(true)
  const [lastUpdated, setLastUpdated]: any = useState(null)
  const intervalIdRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const queueManagerStore = useSelector((state: RootState) => state.queueManagerQueues)

  const authStore = useSelector((state: RootState) => state.authentication)

  const [textFilter, setTextFilter]: any = useState('')
  // incremented by the "Reset filters" button of the empty state
  const [resetFiltersTrigger, setResetFiltersTrigger] = useState(0)
  const updateTextFilter = (newTextFilter: string) => {
    setTextFilter(newTextFilter)
    setPageNum(1)
  }

  const debouncedUpdateTextFilter = useMemo(() => debounce(updateTextFilter, 400), [])

  // stop invocation of debounced function after unmounting
  useEffect(() => {
    return () => {
      debouncedUpdateTextFilter.cancel()
    }
  }, [debouncedUpdateTextFilter])

  const [outcomeFilter, setOutcomeFilter]: any = useState('')
  const updateOutcomeFilter = (newOutcomeFilter: string) => {
    setOutcomeFilter(newOutcomeFilter)
    setPageNum(1)
  }

  const [sortOrder, setSortOrder] = useState(DEFAULT_CALLS_SORT_ORDER)
  const updateSortOrder = (newSortOrder: string) => {
    setSortOrder(newSortOrder)
    setPageNum(1)
  }

  const [queueManagerFilter, setQueueManagerFilter]: any = useState([])
  // the filter reads the saved queues after the first render: fetching before that
  // shows a first result that is replaced right away
  const [queuesFilterReady, setQueuesFilterReady] = useState(false)
  const [emptyQueueFilter, setEmptyQueueFilter]: any = useState(false)

  const updateQueueManagerFilter = (newQueuesFilter: string[]) => {
    setQueuesFilterReady(true)
    setQueueManagerFilter(newQueuesFilter)
    setPageNum(1)
    setCallsLoaded(false)
  }

  const fetchCalls = async (numHours: number) => {
    let selectedQueues = queueManagerFilter

    if (!isEmpty(selectedQueues)) {
      setEmptyQueueFilter(false)
      try {
        setCallsError('')
        setCallsLoaded(false)

        const res = await retrieveAndFilterQueueCalls(
          pageNum,
          textFilter.trim(),
          outcomeFilter,
          selectedQueues,
          numHours,
          pageSize,
          sortOrder,
        )

        res.rows = res.rows.map((call: any) => {
          call.queueId = call.queuename
          call.queueName = queueManagerStore.queues[call.queuename]?.name

          // queuename attribute name is misleading
          delete call.queuename

          return call
        })
        setCalls(res)
        setLastUpdated(new Date())
      } catch (e) {
        console.error(e)
        setCallsError(t('Queues.Cannot retrieve calls') || '')
      }
      setCallsLoaded(true)
    } else {
      // no queue selected: drop the rows of the previous selection
      setCalls({ count: 0, rows: [] })
      setCallsLoaded(true)
      setEmptyQueueFilter(true)
    }
  }

  // queue_recall can take longer than the refresh interval on a busy server:
  // skip a refresh while a request is still running, so they don't pile up
  const pendingFetchesRef = useRef(0)
  const fetchCallsTracked = async (numHours: number) => {
    pendingFetchesRef.current++
    try {
      await fetchCalls(numHours)
    } finally {
      pendingFetchesRef.current--
    }
  }

  // retrieve calls
  useEffect(() => {
    if (firstRender) {
      setFirstRender(false)
      return
    }
    if (!queuesFilterReady) {
      return
    }

    const setupCallsInterval = () => {
      const numHours = getQueuesCallsLoadPeriod(authStore.username || '')

      // fetch stats immediately
      fetchCallsTracked(numHours)

      // clear previous interval (if exists)
      if (intervalIdRef.current) {
        clearInterval(intervalIdRef.current)
      }

      const refreshInterval =
        loadPreference('queuesCallsRefreshInterval', authStore.username) ||
        DEFAULT_CALLS_REFRESH_INTERVAL

      intervalIdRef.current = setInterval(() => {
        if (pendingFetchesRef.current === 0) {
          fetchCallsTracked(numHours)
        }
      }, refreshInterval * 1000)
    }

    setupCallsInterval()

    return () => {
      if (intervalIdRef.current) {
        clearInterval(intervalIdRef.current)
        intervalIdRef.current = null
      }
    }
  }, [
    firstRender,
    queuesFilterReady,
    pageNum,
    pageSize,
    textFilter,
    outcomeFilter,
    sortOrder,
    queueManagerFilter,
    authStore?.username,
  ])

  function goToPreviousPage() {
    if (pageNum > 1) {
      setPageNum(pageNum - 1)
    }
  }

  function goToNextPage() {
    if (pageNum < calls.totalPages) {
      setPageNum(pageNum + 1)
    }
  }

  // export to csv section
  const formatDataAsCSV = (data: any) => {
    const headers = ['Time', 'Queue', 'Name', 'Company', 'Outcome']

    const csvContent = [
      headers.join(','),
      ...data.map((row: any) =>
        [
          formatDateLoc(row.time * 1000, 'PP'),
          row.queueName,
          row.name || row.cid,
          row.company || '-',
          t(`Queues.outcome_${row.event}`),
        ]
          .map((value) => `"${value}"`)
          .join(','),
      ),
    ].join('\n')

    return csvContent
  }

  const handleExportCSV = () => {
    const dataToExport = calls?.rows || []

    const csvContent = formatDataAsCSV(dataToExport)
    const blob = new Blob([csvContent], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.setAttribute('download', 'table_data.csv')
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }

  const columns = [
    {
      header: t('Queues.Time'),
      cell: (call: any) => <CallsDate call={call} isInQueue={true} />,
      className:
        'py-3.5 pl-4 pr-3 text-left text-sm font-semibold sm:pl-6 text-gray-700 dark:text-gray-200',
    },
    {
      header: t('Queues.Queue'),
      cell: (call: any) => (
        <div>
          <div>{call.queueName}</div>
          <div className='text-gray-500 dark:text-gray-500'>{call.queueId}</div>
        </div>
      ),
      className: 'px-3 py-3.5 text-left text-sm font-semibold text-gray-700 dark:text-gray-200',
    },
    {
      header: t('Queues.Name'),
      cell: (call: any) => (
        <>
          {call.name && (
            <div onClick={() => openShowQueueCallDrawer(call, queueManagerStore.queues)}>
              <span className={classNames(call.cid && 'cursor-pointer hover:underline')}>
                {call.name}
              </span>
            </div>
          )}
          <div
            onClick={() => openShowQueueCallDrawer(call, queueManagerStore.queues)}
            className={classNames(call.name && 'text-gray-500 dark:text-gray-500')}
          >
            <span className='cursor-pointer hover:underline'>{call.cid}</span>
          </div>
        </>
      ),
      className: 'px-3 py-3.5 text-left text-sm font-semibold text-gray-700 dark:text-gray-200',
    },
    {
      header: t('Queues.Company'),
      cell: (call: any) => call.company || '-',
      className: 'px-3 py-3.5 text-left text-sm font-semibold text-gray-700 dark:text-gray-200',
    },
    {
      header: t('Queues.Outcome'),
      cell: (call: any) => (
        <div className='flex items-center'>
          <span>{getCallIcon(call)}</span>
          <span>{t(`Queues.outcome_${call.event}`)}</span>
        </div>
      ),
      className: 'px-3 py-3.5 text-left text-sm font-semibold text-gray-700 dark:text-gray-200',
    },
    {
      header: '',
      cell: (call: any) => (
        <div className='text-right'>
          <FontAwesomeIcon
            icon={faAngleRight}
            className='h-3 w-3 cursor-pointer text-gray-500 dark:text-gray-500'
            aria-hidden='true'
            onClick={() => openShowQueueCallDrawer(call, queueManagerStore.queues)}
          />
        </div>
      ),
      className: 'relative py-3.5 pl-3 pr-4 sm:pr-6',
    },
  ]

  return (
    <div className={classNames(className)}>
      <div className='flex flex-col flex-wrap xl:flex-row justify-between gap-x-4 xl:items-end'>
        <NotManagedCallsFilter
          resetTrigger={resetFiltersTrigger}
          updateTextFilter={debouncedUpdateTextFilter}
          updateOutcomeFilter={updateOutcomeFilter}
          updateSortOrder={updateSortOrder}
          updateQueueManagerFilter={updateQueueManagerFilter}
        />
        <div className='flex items-center justify-end text-sm pb-4 xl:pb-7'>
          <div className='flex items-center justify-between'>
            <div className='flex items-center mr-2'>
              <Button variant='primary' onClick={handleExportCSV}>
                <FontAwesomeIcon icon={faDownload} className='mr-2 h-4 w-4' />{' '}
                <span>{t('QueueManager.Download')}</span>
              </Button>
            </div>
            <span className='mr-2'>
              <span className='text-gray-500 dark:text-gray-500'>{t('Queues.Last update')}:</span>{' '}
              <span className='text-gray-500 dark:text-gray-500'>
                {lastUpdated ? formatDateLoc(lastUpdated, 'HH:mm:ss') : '-'}
              </span>
            </span>
          </div>
          <Link href={{ pathname: '/settings', query: { section: 'Queues' } }}>
            <span className='hover:underline text-gray-900 font-semibold dark:text-gray-100'>
              {t('Queues.Settings')}
            </span>
          </Link>
        </div>
      </div>
      {callsError && <InlineNotification type='error' title={callsError}></InlineNotification>}
      {!callsError && (
        <div className='mx-auto'>
          <div className='flex flex-col'>
            <div className='-my-2 -mx-4 overflow-x-auto sm:-mx-6 lg:-mx-8'>
              <div className='inline-block min-w-full py-2 align-middle px-2 md:px-6 lg:px-8'>
                <Table
                  columns={columns}
                  data={isCallsLoaded ? calls?.rows || [] : []}
                  isLoading={!isCallsLoaded}
                  emptyState={{
                    title: emptyQueueFilter
                      ? t('QueueManager.No queue selected')
                      : t('Queues.No customers found'),
                    description: emptyQueueFilter
                      ? t('QueueManager.Select queue') || ''
                      : t('Common.Try changing your search filters') || '',
                    icon: (
                      <FontAwesomeIcon
                        icon={emptyQueueFilter ? faPhone : faMagnifyingGlass}
                        aria-hidden='true'
                      />
                    ),
                    action: !emptyQueueFilter && (
                      <Button
                        variant='ghost'
                        size='large'
                        onClick={() => setResetFiltersTrigger((n) => n + 1)}
                      >
                        {t('Common.Reset filters')}
                      </Button>
                    ),
                  }}
                  rowKey={(call: any) => call.id || call.uniqueid || call.cid + call.time}
                  trClassName=''
                  scrollable={true}
                  theadClassName='sticky top-0 bg-gray-100 dark:bg-gray-800 z-[1]'
                  tbodyClassName='text-sm bg-white dark:bg-gray-950 text-gray-700 dark:text-gray-200'
                  footer={
                    !callsError && !!calls?.rows?.length ? (
                      <Pagination
                        currentPage={pageNum}
                        totalPages={calls.totalPages}
                        totalItems={calls?.count || 0}
                        pageSize={pageSize}
                        onPreviousPage={goToPreviousPage}
                        onNextPage={goToNextPage}
                        onSelectPage={(page) => setPageNum(page)}
                        onSelectPageSize={(size) => {
                          setPageSize(size)
                          setPageNum(1)
                        }}
                        isLoading={!isCallsLoaded}
                        itemsName={t('Queues.calls') || ''}
                        className='!mb-0 !px-6'
                      />
                    ) : undefined
                  }
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

NotManagedCalls.displayName = 'NotManagedCalls'
