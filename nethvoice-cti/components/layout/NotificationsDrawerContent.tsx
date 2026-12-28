// Copyright (C) 2024 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { ComponentPropsWithRef, forwardRef, useEffect, useRef, useState } from 'react'
import classNames from 'classnames'
import { useDispatch, useSelector } from 'react-redux'
import { useTranslation } from 'react-i18next'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faBell, faCircleNotch, faMagnifyingGlass } from '@fortawesome/free-solid-svg-icons'
import { formatDateLoc } from '../../lib/dateTime'
import { groupByDay } from '../../lib/notificationCenter'
import type { NotificationCategory, NotificationItem } from '../../lib/notificationCenter'
import { getErrorDescription } from '../../lib/notifications'
import { Dispatch, RootState, store } from '../../store'
import { Button, ConfirmationModal, EmptyState, InlineNotification } from '../common'
import { CustomThemedTooltip } from '../common/CustomThemedTooltip'
import { DrawerHeader } from '../common/DrawerHeader'
import { Skeleton } from '../common/Skeleton'
import { getMenuButtonId, MENU_TOOLTIP_ID, NotificationRow } from '../notifications/NotificationRow'

const FILTERS: { category: NotificationCategory; label: string }[] = [
  { category: 'all', label: 'Notifications.All' },
  { category: 'calls', label: 'Notifications.Calls' },
  { category: 'voicemail', label: 'Notifications.Voicemail' },
  { category: 'ai', label: 'Notifications.AI' },
]

const CLOCK_INTERVAL_MS = 30000
const SKELETON_ROWS = 6

export interface NotificationsDrawerContentProps extends ComponentPropsWithRef<'div'> {}

export const NotificationsDrawerContent = forwardRef<
  HTMLButtonElement,
  NotificationsDrawerContentProps
>(({ className, ...props }, ref) => {
  const { t } = useTranslation()
  const dispatch = useDispatch<Dispatch>()
  const { items, unreadCount, nextCursor, category, status, isNetworkError } = useSelector(
    (state: RootState) => state.notifications,
  )
  const [now, setNow] = useState(() => new Date())
  const [isLoadingMore, setIsLoadingMore] = useState(false)
  const [failedCursor, setFailedCursor] = useState('')
  const [isRemoveAllShown, setIsRemoveAllShown] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)
  const cancelRemoveAllRef = useRef<HTMLButtonElement>(null)

  const isEmpty = !items.length
  const hasOnlyMorePages = status === 'ready' && isEmpty && Boolean(nextCursor)
  const hasFailed =
    isEmpty && (status === 'error' || (hasOnlyMorePages && failedCursor === nextCursor))
  const isLoading =
    isEmpty && !hasFailed && (status === 'idle' || status === 'loading' || hasOnlyMorePages)

  useEffect(() => {
    const clock = setInterval(() => setNow(new Date()), CLOCK_INTERVAL_MS)
    return () => clearInterval(clock)
  }, [])

  useEffect(() => {
    if (store.getState().notifications.status === 'error') {
      dispatch.notifications.load()
    }
    return () => {
      if (store.getState().notifications.category !== 'all') {
        dispatch.notifications.setCategory('all')
      }
    }
  }, [dispatch])

  const focusContent = () => contentRef.current?.focus()

  const loadMore = async () => {
    const cursor = nextCursor
    const lastId = items[items.length - 1]?.id
    setFailedCursor('')
    setIsLoadingMore(true)
    await dispatch.notifications.loadMore()
    setIsLoadingMore(false)

    const next = store.getState().notifications
    if (!next.items.length && next.nextCursor === cursor) {
      setFailedCursor(cursor)
    }
    if (lastId !== undefined && !next.nextCursor) {
      document.getElementById(getMenuButtonId(lastId))?.focus()
    }
  }

  const loadMoreRef = useRef(loadMore)
  loadMoreRef.current = loadMore

  useEffect(() => {
    if (hasOnlyMorePages) {
      loadMoreRef.current()
    }
  }, [hasOnlyMorePages, nextCursor])

  const focusAfterRemoval = ({ id }: NotificationItem) => {
    const index = items.findIndex((item) => item.id === id)
    const neighbour = items[index + 1] ?? items[index - 1]
    setTimeout(() => {
      const button = neighbour && document.getElementById(getMenuButtonId(neighbour.id))
      if (button) {
        button.focus()
      } else {
        focusContent()
      }
    })
  }

  const getDayLabel = (day: string) => {
    if (day === 'today') {
      return t('Notifications.Today')
    }
    if (day === 'yesterday') {
      return t('Notifications.Yesterday')
    }
    return formatDateLoc(new Date(`${day}T00:00:00`), 'PPP')
  }

  const bulkActions = category === 'all' && !isEmpty && (
    <>
      <Button
        type='button'
        variant='ghost'
        disabled={!unreadCount}
        onClick={() => dispatch.notifications.markAllRead()}
      >
        {t('Notifications.Mark all read')}
      </Button>
      <Button type='button' variant='ghost' onClick={() => setIsRemoveAllShown(true)}>
        {t('Notifications.Remove all')}
      </Button>
    </>
  )

  return (
    <>
      <DrawerHeader
        title={t('Notifications.Notifications')}
        rightContent={<div className='mr-2 hidden items-center xl:flex'>{bulkActions}</div>}
      />
      <div
        className={classNames('px-6 pb-6 focus:outline-none', className)}
        {...props}
        ref={contentRef}
        tabIndex={-1}
      >
        <div
          role='group'
          aria-label={t('Notifications.Category') || ''}
          className='mt-6 flex flex-wrap gap-2'
        >
          {FILTERS.map((filter) => (
            <button
              key={filter.category}
              type='button'
              aria-pressed={category === filter.category}
              className={classNames(
                'rounded-full border px-3 py-1 text-sm font-medium transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-primaryLight dark:focus-visible:ring-primaryDark',
                category === filter.category
                  ? 'border-primary bg-primaryLighter text-primary dark:border-primaryDark dark:bg-gray-800 dark:text-primaryDark'
                  : 'border-gray-300 text-secondaryNeutral hover:bg-gray-100 dark:border-gray-600 dark:text-secondaryNeutralDark dark:hover:bg-gray-800',
              )}
              onClick={() => dispatch.notifications.setCategory(filter.category)}
            >
              {t(filter.label)}
            </button>
          ))}
        </div>
        {bulkActions && <div className='-ml-3 mt-4 flex flex-wrap xl:hidden'>{bulkActions}</div>}

        {isLoading && (
          <ul
            aria-busy='true'
            aria-label={t('Common.Loading') || ''}
            className='mt-6 divide-y divide-layoutDivider dark:divide-layoutDividerDark'
          >
            {Array.from({ length: SKELETON_ROWS }).map((_, index) => (
              <li key={index} className='flex gap-3 py-4'>
                <Skeleton variant='circular' className='h-6 w-6 shrink-0' />
                <div className='flex flex-1 flex-col gap-2'>
                  <Skeleton width='50%' />
                  <Skeleton width='75%' />
                  <Skeleton width='25%' />
                </div>
              </li>
            ))}
          </ul>
        )}

        {hasFailed && (
          <div className='mt-6'>
            <InlineNotification
              type='error'
              title={t('Notifications.Cannot retrieve notifications')}
            >
              {getErrorDescription(status === 'error' && isNetworkError)}
            </InlineNotification>
            <Button
              type='button'
              variant='white'
              className='mt-4'
              onClick={() => (status === 'error' ? dispatch.notifications.load() : loadMore())}
            >
              {t('Notifications.Try again')}
            </Button>
          </div>
        )}

        {status === 'ready' && isEmpty && !nextCursor && (
          <EmptyState
            className='mt-6'
            title={
              category === 'all'
                ? t('Notifications.No notifications yet')
                : t('Notifications.No notifications found')
            }
            description={
              category === 'all' ? undefined : t('Notifications.Try changing your filters') || ''
            }
            icon={
              <FontAwesomeIcon
                icon={category === 'all' ? faBell : faMagnifyingGlass}
                aria-hidden='true'
              />
            }
          >
            {category !== 'all' && (
              <Button
                type='button'
                variant='white'
                onClick={() => {
                  dispatch.notifications.setCategory('all')
                  focusContent()
                }}
              >
                {t('Notifications.Reset filters')}
              </Button>
            )}
          </EmptyState>
        )}

        {groupByDay(items, now).map(({ day, items: dayItems }) => (
          <section key={day} className='mt-6'>
            <h3 className='text-sm font-medium text-secondaryNeutral dark:text-secondaryNeutralDark'>
              {getDayLabel(day)}
            </h3>
            <ul className='divide-y divide-layoutDivider dark:divide-layoutDividerDark'>
              {dayItems.map((item) => (
                <NotificationRow key={item.id} item={item} now={now} onRemove={focusAfterRemoval} />
              ))}
            </ul>
          </section>
        ))}

        {!isEmpty && nextCursor && (
          <Button
            type='button'
            variant='white'
            className='mt-4'
            aria-busy={isLoadingMore}
            onClick={loadMore}
          >
            {isLoadingMore && (
              <FontAwesomeIcon
                icon={faCircleNotch}
                spin
                className='mr-2 h-4 w-4'
                aria-hidden='true'
              />
            )}
            {t('Notifications.Show more')}
          </Button>
        )}
      </div>

      <CustomThemedTooltip id={MENU_TOOLTIP_ID} place='left' />

      <ConfirmationModal
        show={isRemoveAllShown}
        focus={cancelRemoveAllRef}
        onClose={() => setIsRemoveAllShown(false)}
        afterLeave={() => {
          if (!store.getState().notifications.items.length) {
            focusContent()
          }
        }}
        title={t('Notifications.Remove all notifications')}
        description={t('Notifications.Remove all description')}
        confirmLabel={t('Notifications.Remove')}
        onConfirm={() => {
          setIsRemoveAllShown(false)
          dispatch.notifications.removeAll()
        }}
      />
    </>
  )
})

NotificationsDrawerContent.displayName = 'NotificationsDrawerContent'
