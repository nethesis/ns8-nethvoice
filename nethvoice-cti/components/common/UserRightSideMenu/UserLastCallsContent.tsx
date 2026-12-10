// Copyright (C) 2024 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState, useEffect, useRef, useCallback, useMemo, memo } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faPhone,
  faUsers,
  faSortAmountAsc,
  faCheck,
  faEllipsisVertical,
  faArrowRightLong,
  faUserPlus,
  faFilter,
  faMagnifyingGlass,
} from '@fortawesome/free-solid-svg-icons'
import { Button, Avatar, EmptyState, Dropdown, Badge } from '../../common'
import { useSelector } from 'react-redux'
import { RootState, store } from '../../../store'
import { useTranslation } from 'react-i18next'
import {
  CallTypes,
  collapseCallsByLinkedid,
  getLastCallsKey,
  getEffectiveCnam,
  lastCallsLoader,
} from '../../../lib/history'
import { getNMonthsAgoDate } from '../../../lib/utils'
import { formatDateLoc, getTimeDifference } from '../../../lib/dateTime'
import type { SortTypes } from '../../../lib/history'
import { UserCallStatusIcon } from '../../history/UserCallStatusIcon'
import { getJSONItem, setJSONItem } from '../../../lib/storage'
import { getLastCallsSort } from '../../../lib/lastCallsSort'
import { openCreateLastCallContact, openShowContactDrawer } from '../../../lib/phonebook'
import { getOperatorByPhoneNumber, openShowOperatorDrawer } from '../../../lib/operators'
import { CallDetails } from '../../history/CallDetails'
import Link from 'next/link'
import { Skeleton } from '../../common/Skeleton'
import { customScrollbarClass } from '../../../lib/utils'
import { CustomThemedTooltip } from '../CustomThemedTooltip'
import { format, utcToZonedTime } from 'date-fns-tz'
import { formatDistanceToNowStrict } from 'date-fns'
import { enGB, it } from 'date-fns/locale'
import i18next from 'i18next'

type LastCallTypes = CallTypes

type LastCallsTypes = LastCallTypes[]

interface LastCallItemProps {
  call: LastCallTypes
  operators: any
  queuesStore: any
  t: (key: string) => string
  openLastCardUserDrawer: (userInformation: any) => void
  handleCreateContact: (call: any) => void
}

// The colleague on the other side of the call, matched by number like the name in
// CallDetails: matching by display name could pick a contact with a colleague's name,
// and an unknown incoming caller would resolve to the user's own extension (dst)
const getCallOperator = (call: any, operators: any): any =>
  getOperatorByPhoneNumber(call?.direction === 'in' ? call?.src || call?.cnum : call?.dst, operators)

const LastCallItem = memo(
  ({
    call,
    operators,
    queuesStore,
    t,
    openLastCardUserDrawer,
    handleCreateContact,
  }: LastCallItemProps) => {
    const [isHovered, setIsHovered] = useState(false)
    const [showQueueTooltip, setShowQueueTooltip] = useState(false)
    const queueLabelRef = useRef<HTMLDivElement | null>(null)

    // Keep the same timezone behavior used by the generic CallsDate component
    const diffValueConversation = (diffValueOriginal: number) => {
      const sign = diffValueOriginal >= 0 ? '+' : '-'
      const hours = Math.abs(diffValueOriginal).toString().padStart(2, '0')
      return `${sign}${hours}00`
    }

    const getLocalTimezoneOffset = () => {
      const localTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone
      return format(new Date(), 'xx', { timeZone: localTimezone })
    }

    const getDifferenceBetweenTimezone = () => {
      const differenceValueBetweenTimezone = getTimeDifference(false)
      return diffValueConversation(differenceValueBetweenTimezone)
    }

    const getCompactTimeAgo = (call: any) => {
      const localTimeZone = getLocalTimezoneOffset()
      const differenceBetweenTimezone = getDifferenceBetweenTimezone()
      const selectedLanguage = i18next?.languages[0] || 'en'

      const shortIt = {
        ...it,
        formatDistance: (token: string, count: number, options?: any) => {
          const map: Record<string, string> = {
            xSeconds: 's',
            xMinutes: 'm',
            xHours: 'h',
            xDays: 'g',
            xMonths: 'mes',
            xYears: 'a',
          }

          const unit = map[token] || ''
          const suffix = options?.addSuffix
            ? options.comparison && options.comparison > 0
              ? ' tra'
              : ' fa'
            : ''

          return `${count}${unit}${suffix}`
        },
      }

      const shortEn = {
        ...enGB,
        formatDistance: (token: string, count: number, options?: any) => {
          const map: Record<string, string> = {
            xSeconds: 's',
            xMinutes: 'm',
            xHours: 'h',
            xDays: 'd',
            xMonths: 'mo',
            xYears: 'y',
          }

          const unit = map[token] || ''
          const suffix = options?.addSuffix
            ? options.comparison && options.comparison > 0
              ? ' in'
              : ' ago'
            : ''

          return `${count}${unit}${suffix}`
        },
      }

      const callDate = utcToZonedTime(call?.time * 1000, differenceBetweenTimezone)

      return formatDistanceToNowStrict(callDate, {
        addSuffix: true,
        locale: selectedLanguage === 'it' ? shortIt : shortEn,
      })
    }

    const getCallDateString = (call: any) => {
      const selectedLanguage = i18next?.languages[0] || 'en'
      const differenceBetweenTimezone = getDifferenceBetweenTimezone()
      return format(
        utcToZonedTime(call?.time * 1000, differenceBetweenTimezone),
        'd MMM yyyy HH:mm',
        { locale: selectedLanguage === 'it' ? it : enGB },
      )
    }

    const isIncoming = call.direction === 'in'
    const hasNoInfo = isIncoming
      ? !(getEffectiveCnam(call.cnam, call.src || call.cnum) || call.ccompany)
      : !(getEffectiveCnam(call.dst_cnam, call.dst) || call.dst_ccompany)
    const callOperator = getCallOperator(call, operators)
    // the avatar opens the colleague, the contact or "create contact": none of them without a number
    const canOpenDrawer = !!callOperator || !hasNoInfo || !!(isIncoming ? call?.src : call?.dst)
    const isQueueCall =
      !!call?.queue ||
      !!call?.queue_name ||
      (typeof call?.channel === 'string' && call.channel.includes('from-queue'))
    const queueId = call?.queue || ''
    const queueName = call?.queue_name || queuesStore?.queues?.[call?.queue]?.name || ''
    const queueLabelBase = queueName
      ? queueId
        ? `${queueName} ${queueId}`
        : queueName
      : queueId || t('QueueManager.Queue')
    const queueLabel = queueLabelBase

    useEffect(() => {
      if (!isQueueCall) {
        setShowQueueTooltip(false)
        return
      }

      const updateTooltipVisibility = () => {
        const element = queueLabelRef.current
        setShowQueueTooltip(!!element && element.scrollWidth > element.clientWidth)
      }

      updateTooltipVisibility()
      window.addEventListener('resize', updateTooltipVisibility)

      return () => {
        window.removeEventListener('resize', updateTooltipVisibility)
      }
    }, [isQueueCall, queueLabel])

    const renderCallDetails = (direction: 'in' | 'out') => (
      <CallDetails
        call={call}
        operators={operators}
        hideName={true}
        fromHistory={false}
        isQueueBadgeAvailable={call.channel.includes('from-queue')}
        direction={direction}
        lastCallsType='user'
        tooltipPlace='top'
      />
    )

    const renderCallNumber = (direction: 'in' | 'out') => (
      <CallDetails
        call={call}
        operators={operators}
        hideNumber={true}
        highlightNumber={true}
        isExtensionNumberLastCalls={true}
        direction={direction}
      />
    )

    return (
      <div
        className='group relative flex items-center px-6 py-4'
        onMouseEnter={() => hasNoInfo && setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
      >
        <div
          className='absolute inset-0 group-hover:bg-dropdownBgHover dark:group-hover:bg-dropdownBgHoverDark'
          aria-hidden='true'
        />
        <div className='relative min-w-0 flex-1'>
          <div className='flex items-start'>
            <Avatar
              size='base'
              placeholderType='person'
              src={callOperator?.avatarBase64}
              status={callOperator?.mainPresence}
              className={canOpenDrawer ? 'cursor-pointer' : 'cursor-default'}
              onClick={canOpenDrawer ? () => openLastCardUserDrawer(call) : undefined}
            />
            <div className='ml-4 truncate flex flex-col gap-1.5'>
              <div className='flex items-center'>
                <div
                  className={`text-sm font-medium text-gray-700 dark:text-gray-200 w-32 xl:w-40 2xl:w-48`}
                >
                  {renderCallDetails(call.direction === 'in' ? 'in' : 'out')}
                </div>
              </div>

              {isQueueCall && (
                <div>
                  <>
                    <Badge
                      size='small'
                      variant='offline'
                      rounded='full'
                      className='overflow-hidden'
                      data-tooltip-id={
                        showQueueTooltip ? `tooltip-queue-${call?.uniqueid}` : undefined
                      }
                      data-tooltip-content={showQueueTooltip ? queueLabel : undefined}
                    >
                      <FontAwesomeIcon
                        icon={faUsers}
                        className='h-4 w-4 mr-2 ml-1'
                        aria-hidden='true'
                      />
                      <div
                        ref={queueLabelRef}
                        className={`truncate max-w-20 xl:max-w-28 2xl:max-w-40 mr-1`}
                      >
                        {queueLabel}
                      </div>
                    </Badge>
                    {showQueueTooltip && (
                      <CustomThemedTooltip id={`tooltip-queue-${call?.uniqueid}`} place='top' />
                    )}
                  </>
                </div>
              )}

              <div className='truncate text-sm text-primary dark:text-primaryDark'>
                <div className='flex items-center'>
                  <UserCallStatusIcon call={call} tooltipPlace='bottom' />
                  <span className='cursor-pointer hover:underline'>
                    {renderCallNumber(call.direction === 'in' ? 'in' : 'out')}
                  </span>
                </div>
              </div>

              <div
                className='truncate text-sm leading-5 text-tertiaryNeutral dark:text-tertiaryNeutralDark'
                data-tooltip-id={`tooltip-lastcall-date-${call.uniqueid}`}
                data-tooltip-content={getCallDateString(call)}
              >
                {getCompactTimeAgo(call)} ({getCallDateString(call)})
              </div>
              <CustomThemedTooltip id={`tooltip-lastcall-date-${call.uniqueid}`} place='bottom' />
            </div>
          </div>

          {/* Create contact button */}
          {hasNoInfo && isHovered && (
            <div className='absolute right-0 top-0'>
              <Button
                variant='ghost'
                className='flex items-center border dark:border-borderDark border-borderLight dark:hover:bg-hoverDark hover:bg-hoverLight'
                onClick={() => handleCreateContact(call)}
                size='small'
              >
                <FontAwesomeIcon
                  className='text-base dark:text-textBlueDark text-textBlueLight'
                  icon={faUserPlus}
                />
              </Button>
            </div>
          )}
        </div>
      </div>
    )
  },
)

LastCallItem.displayName = 'LastCallItem'

export const UserLastCallsContent = () => {
  const { t } = useTranslation()
  const operators = useSelector((state: RootState) => state.operators.operators)
  const username = useSelector((state: RootState) => state.user.username)
  const feature_codes = useSelector((state: RootState) => state.user.feature_codes)
  const queuesStore = useSelector((state: RootState) => state.queues)
  const [lastCalls, setLastCalls]: any = useState<LastCallsTypes>()
  const [filteredCalls, setFilteredCalls]: any = useState<LastCallsTypes>()
  const firstLoadedRef = useRef<boolean>(false)
  const [isLoading, setIsLoading] = useState<boolean>(false)
  // One sort for both mounts of the panel: the one chosen in this session (in
  // the lastCalls store model), otherwise the saved preference. The menu, the
  // first load, the reloads and the sort change all read this value.
  const sortChoice = useSelector((state: RootState) => state.lastCalls.sortChoice)
  const sort: SortTypes = useMemo(
    () =>
      getLastCallsSort(
        sortChoice,
        username,
        (getJSONItem(`preferences-${username}`) || {}).lastUserCallsSort,
      ),
    [sortChoice, username],
  )
  const { profile } = useSelector((state: RootState) => state.user)
  const [directionFilter, setDirectionFilter] = useState<string>('all')

  const reloadSeq = useSelector((state: RootState) => state.lastCalls.reloadSeq)
  // the request whose answer this panel shows: a later one replaces it
  const requestRef = useRef<{ id: number; key: string }>({ id: 0, key: '' })

  // The loads go through the shared lastCallsLoader: one at a time, and one
  // request for both mounts of the panel when they see the same reload.
  const getLastCallsList = useCallback(
    async (newSort: SortTypes, seq: number = 0) => {
      if (profile?.macro_permissions?.cdr?.value) {
        const dateStart = getNMonthsAgoDate(2)
        const dateEnd = getNMonthsAgoDate()
        const request = {
          username,
          dateFrom: formatDateLoc(dateStart, 'yyyyMMdd'),
          dateTo: formatDateLoc(dateEnd, 'yyyyMMdd'),
          sort: newSort,
        }
        const key = getLastCallsKey(request)
        const id = requestRef.current.id + 1
        requestRef.current = { id, key }
        try {
          const result = await lastCallsLoader.load(key, request, seq)
          if (requestRef.current.id !== id || result.key !== key || !result.data) {
            return
          }
          // Legs are kept as they come; applyFilters collapses them once the
          // direction filter has run (see there).
          setLastCalls(result.data.rows)
        } catch (error) {
          // the error has been handled by getLastCalls
        } finally {
          if (requestRef.current.id === id) {
            setIsLoading(false)
          }
        }
      }
    },
    [username, profile?.macro_permissions?.cdr?.value],
  )

  const applyFilters = useCallback(
    (calls: LastCallsTypes, direction: string) => {
      if (!calls) return

      let result = [...calls]

      if (direction !== 'all') {
        result = result.filter((call) => call.direction === direction)
      }

      // Get audio test code from feature_codes, fallback to '*41' if not available
      const audioTestCode = feature_codes?.audio_test || '*41'

      result = result.filter((call) => {
        const numberToCheck = call.direction === 'in' ? call.src : call.dst
        return !numberToCheck?.includes(audioTestCode)
      })

      // One entry per call: the history API returns every leg, so the members a
      // queue or ring group rang would otherwise repeat the same call. It runs
      // AFTER the direction filter: the leg kept by the collapse is the call's
      // last answered one, so a call received and then transferred out would be
      // kept as its outgoing leg and drop out of the "incoming" filter.
      result = collapseCallsByLinkedid(result as any) as any

      setFilteredCalls(result)
    },
    [feature_codes?.audio_test],
  )

  const handleDirectionFilter = useCallback(
    (direction: string) => {
      setDirectionFilter(direction)
      if (lastCalls) {
        applyFilters(lastCalls, direction)
      }
    },
    [lastCalls, applyFilters],
  )

  // The new sort goes to the store, which both mounts read, and to the saved
  // preference; each mount then loads it (see the effect on sort below), with
  // one request for both.
  const sortCalls = useCallback(
    (newSort: SortTypes): void => {
      const preferences = getJSONItem(`preferences-${username}`) || {}
      preferences['lastUserCallsSort'] = newSort
      setJSONItem(`preferences-${username}`, preferences)
      store.dispatch.lastCalls.setSortChoice({ username, sort: newSort })
    },
    [username],
  )

  // the sort of the rows on screen
  const loadedSortRef = useRef<SortTypes | null>(null)

  const [firstRender, setFirstRender] = useState(true)

  useEffect(() => {
    if (firstRender) {
      setFirstRender(false)
      return
    }
    if (username && !firstLoadedRef.current) {
      firstLoadedRef.current = true
      loadedSortRef.current = sort
      setIsLoading(true)
      getLastCallsList(sort, reloadSeq)
    }

    return () => {
      /* cleanup */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [username, firstRender, getLastCallsList, sort])

  // The sort has changed, in this mount or in the other one.
  useEffect(() => {
    if (!firstLoadedRef.current || loadedSortRef.current === sort) {
      return
    }
    loadedSortRef.current = sort
    getLastCallsList(sort, reloadSeq)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sort])

  // A call or a ring has ended (see Layout): the history has a new leg, also when
  // the call was not answered (a missed call is listed too).
  const shownReloadSeqRef = useRef(reloadSeq)
  useEffect(() => {
    if (reloadSeq === shownReloadSeqRef.current) {
      return
    }
    shownReloadSeqRef.current = reloadSeq
    loadedSortRef.current = sort
    setIsLoading(true)
    getLastCallsList(sort, reloadSeq)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadSeq])

  const openLastCardUserDrawer = useCallback((userInformation: any) => {
    // a colleague opens its operator drawer, like its name does
    const operator = getCallOperator(userInformation, operators)
    if (operator) {
      openShowOperatorDrawer({ ...operator, lastCallsType: 'user' })
      return
    }

    const isIncoming = userInformation?.direction === 'in'
    const rawName = isIncoming ? userInformation?.cnam : userInformation?.dst_cnam
    const extension = isIncoming ? userInformation?.src : userInformation?.dst
    const phoneNumber = isIncoming ? (userInformation?.src || userInformation?.cnum) : userInformation?.dst
    const effectiveName = getEffectiveCnam(rawName, phoneNumber)
    const company = isIncoming ? userInformation?.ccompany : userInformation?.dst_ccompany

    if (effectiveName || company) {
      const contact = {
        displayName: effectiveName || company || '-',
        kind: 'person',
        extension: extension,
      }
      openShowContactDrawer(contact)
    } else if (extension) {
      openCreateLastCallContact({ extension })
    }
  }, [operators])

  const handleCreateContact = useCallback((call: any) => {
    const isIncoming = call?.direction === 'in'
    const extension = isIncoming ? call?.src : call?.dst
    if (extension) {
      openCreateLastCallContact({ extension })
    }
  }, [])

  useEffect(() => {
    if (lastCalls) {
      applyFilters(lastCalls, directionFilter)
    }
  }, [lastCalls, directionFilter, applyFilters])

  return (
    <>
      <div className='flex h-full flex-col bg-elevation0 dark:bg-elevation0Dark'>
        <div className='py-4 px-6'>
          <div className='flex items-center justify-between'>
            <h2 className='text-lg font-medium text-primaryNeutral dark:text-primaryNeutralDark leading-7'>
              {t('LastCalls.Last calls')}
            </h2>
            <div className='flex gap-2 items-center'>
              <Dropdown
                items={
                  <>
                    <Dropdown.Header>
                      <span className='font-poppins font-light'>{t('LastCalls.Filter by')}</span>
                    </Dropdown.Header>
                    <Dropdown.Item onClick={() => handleDirectionFilter('all')}>
                      <span className='font-poppins font-light'>{t('LastCalls.All calls')}</span>
                      {directionFilter === 'all' && (
                        <FontAwesomeIcon icon={faCheck} className='ml-auto text-emerald-700' />
                      )}
                    </Dropdown.Item>
                    <Dropdown.Item onClick={() => handleDirectionFilter('in')}>
                      <span className='font-poppins font-light'>{t('LastCalls.Incoming')}</span>
                      {directionFilter === 'in' && (
                        <FontAwesomeIcon icon={faCheck} className='ml-auto text-emerald-700' />
                      )}
                    </Dropdown.Item>
                    <Dropdown.Item onClick={() => handleDirectionFilter('out')}>
                      <span className='font-poppins font-light'>{t('LastCalls.Outgoing')}</span>
                      {directionFilter === 'out' && (
                        <FontAwesomeIcon icon={faCheck} className='ml-auto text-emerald-700' />
                      )}
                    </Dropdown.Item>
                  </>
                }
                position='left'
              >
                <Button className='flex gap-2 h-9 w-9' variant='white'>
                  <FontAwesomeIcon icon={faFilter} className='h-4 w-4' />
                </Button>
              </Dropdown>

              <Dropdown
                items={
                  <>
                    <Dropdown.Header>
                      <span className='font-poppins font-light'>{t('LastCalls.Sort by')}</span>
                    </Dropdown.Header>
                    <Dropdown.Item onClick={() => sortCalls('time_desc')}>
                      <span className='font-poppins font-light'>{t('LastCalls.Newest')}</span>
                      {sort === 'time_desc' && (
                        <FontAwesomeIcon icon={faCheck} className='ml-auto text-emerald-700' />
                      )}
                    </Dropdown.Item>
                    <Dropdown.Item onClick={() => sortCalls('time_asc')}>
                      <span className='font-poppins font-light'>{t('LastCalls.Oldest')}</span>
                      {sort === 'time_asc' && (
                        <FontAwesomeIcon icon={faCheck} className='ml-auto text-emerald-700' />
                      )}
                    </Dropdown.Item>
                  </>
                }
                position='left'
              >
                <Button className='flex gap-2 h-9 w-9' variant='white'>
                  <FontAwesomeIcon icon={faSortAmountAsc} className='h-4 w-4' />
                </Button>
              </Dropdown>
              <Dropdown
                items={
                  <>
                    <Link
                      href={{ pathname: '/history', query: { section: 'Calls' } }}
                      className='w-full'
                    >
                      <Dropdown.Item icon={faArrowRightLong}>
                        {t('LastCalls.Go to history')}
                      </Dropdown.Item>
                    </Link>
                  </>
                }
                position='left'
              >
                <Button variant='ghost' className='py-2 px-2 h-9 w-9'>
                  <FontAwesomeIcon icon={faEllipsisVertical} className='h-4 w-4' />
                  <span className='sr-only'>{t('LastCalls.Open lastcalls menu')}</span>
                </Button>
              </Dropdown>
            </div>
          </div>
        </div>
        <span className='border-b border-layoutDivider dark:border-layoutDividerDark'></span>
        <ul role='list' className={`flex-1 ${customScrollbarClass}`}>
          {/* Skeleton loader */}
          {isLoading &&
            Array.from(Array(4)).map((_, index) => (
              <li key={`skeleton-${index}`}>
                <div className='group relative flex items-center px-6 py-4'>
                  <div className='relative min-w-0 flex-1'>
                    <div className='flex items-start'>
                      {/* Avatar skeleton - matching Avatar size='base' */}
                      <Skeleton variant='circular' className='h-10 w-10 flex-shrink-0' />

                      <div className='ml-4 truncate flex flex-col gap-1.5'>
                        {/* Name/company skeleton */}
                        <div className='flex items-center'>
                          <div className='text-sm font-medium w-64'>
                            <Skeleton width='85%' height='16px' />
                          </div>
                        </div>

                        {/* Phone number with status icon skeleton */}
                        <div className='truncate text-sm'>
                          <div className='flex items-center'>
                            {/* UserCallStatusIcon skeleton */}
                            <div className='mt-1 text-sm md:mt-0 flex'>
                              <div>
                                <Skeleton
                                  variant='circular'
                                  className='mr-2 h-5 w-8 flex-shrink-0'
                                />
                              </div>
                            </div>
                            <span className='cursor-pointer hover:underline'>
                              <Skeleton width='45%' height='23.25px' />
                            </span>
                          </div>
                        </div>

                        {/* CallsDate skeleton */}
                        <Skeleton width='35%' height='16px' />

                        {/* Queue badge skeleton (conditional) */}
                        <div>
                          <Skeleton width='45%' height='16px' className='rounded-full' />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
                {/* Divider */}
                {index !== 3 && (
                  <div className='px-6 relative'>
                    <div className='border-b border-layoutDivider dark:border-layoutDividerDark'></div>
                  </div>
                )}
              </li>
            ))}

          {/* Empty state */}
          {!isLoading && filteredCalls?.length === 0 && (
            <div className='py-4 px-6'>
              {directionFilter !== 'all' ? (
                <EmptyState
                  title={t(`LastCalls.No ${directionFilter === 'in' ? 'incoming' : 'outgoing'} calls`)}
                  description={t('Common.Try changing your search filters') || ''}
                  icon={<FontAwesomeIcon icon={faMagnifyingGlass} aria-hidden='true' />}
                >
                  <Button variant='ghost' size='large' onClick={() => handleDirectionFilter('all')}>
                    {t('Common.Reset filters')}
                  </Button>
                </EmptyState>
              ) : (
                <EmptyState
                  title={t('LastCalls.No calls')}
                  icon={<FontAwesomeIcon icon={faPhone} aria-hidden='true' />}
                />
              )}
            </div>
          )}

          {!isLoading &&
            filteredCalls?.length! > 0 &&
            filteredCalls.map((call: any, index: number) => (
              <li key={`${call.id}-${index}`}>
                <LastCallItem
                  call={call}
                  operators={operators}
                  queuesStore={queuesStore}
                  t={t}
                  openLastCardUserDrawer={openLastCardUserDrawer}
                  handleCreateContact={handleCreateContact}
                />
                {/* Avoid to show if latest */}
                {index !== filteredCalls?.length - 1 && (
                  <div className='px-6 relative'>
                    <div className='border-b border-layoutDivider dark:border-layoutDividerDark'></div>
                  </div>
                )}
              </li>
            ))}
        </ul>
      </div>
    </>
  )
}
