// Copyright (C) 2024 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import axios from 'axios'
import { handleNetworkError, callPhoneNumber } from './utils'
import { store } from '../store'
import { loadPreference } from './storage'
import { getOperatorByPhoneNumber, openShowOperatorDrawer } from './operators'
import { cloneDeep } from 'lodash'
import { createSerialLoader } from './serialLoader'

export const PAGE_SIZE = 10
export const DEFAULT_CALL_TYPE_FILTER = 'user'
export const DEFAULT_CALL_DIRECTION_FILTER = 'all'
export const DEFAULT_SORT_BY = 'time%20desc'
export const DEFAULT_CONTENT_FILTER = 'all'
export const DEFAULT_QUEUE_FILTER = ''

export function isAnsweredDisposition(disposition?: string) {
  return disposition === 'ANSWERED' || disposition === 'ANSWERED_ELSEWHERE'
}

export function isAnsweredElsewhereDisposition(disposition?: string) {
  return disposition === 'ANSWERED_ELSEWHERE'
}

export function getAnsweredTranslationKey(
  direction: 'Incoming' | 'Outgoing' | 'Internal',
  disposition?: string,
) {
  return isAnsweredElsewhereDisposition(disposition)
    ? `History.${direction} answered elsewhere`
    : `History.${direction} answered`
}

export function getAnsweredIconColorClass(disposition?: string) {
  return isAnsweredElsewhereDisposition(disposition)
    ? 'text-gray-700 dark:text-gray-400'
    : 'text-green-600 dark:text-green-500'
}

export function getHistoryUrl() {
  if (window == undefined) {
    return ''
  }
  // @ts-ignore
  return `${window.CONFIG.API_SCHEME + window.CONFIG.API_ENDPOINT}`
}

export async function search(
  callType: string,
  username: string,
  from: string,
  to: string,
  textSearch: string,
  sort: string,
  type: string,
  pageNum: number,
  pageSize: number = PAGE_SIZE,
  contentFilter: string = DEFAULT_CONTENT_FILTER,
  queue: string = DEFAULT_QUEUE_FILTER,
  audioTest: string = '',
) {
  if (window == undefined) {
    return
  }
  // Always route through the middleware endpoint so that server-side enrichment
  // (e.g. Local-channel routing-artifact row correction) is applied uniformly,
  // regardless of the active content filter.
  try {
    const { data } = await axios.get('/history/calls', {
      params: {
        callType,
        username,
        from,
        to,
        textSearch,
        sort,
        direction: type,
        pageNum,
        pageSize,
        artifact: contentFilter,
        queue,
        // Let the middleware drop audio-test (echo) calls before pagination so
        // pages are not left short by client-side filtering.
        audioTest,
      },
    })
    return data
  } catch (error) {
    handleNetworkError(error)
    throw error
  }
}

export const openDrawerHistory = (
  name: string,
  company: string,
  number: string,
  callType: string,
  operators: any,
) => {
  // check if phone number belongs to an operator
  const operatorFound: any = getOperatorByPhoneNumber(number, operators)

  if (operatorFound) {
    const operator = cloneDeep(operatorFound)
    operator.lastCallsType = callType

    // show operator drawer
    openShowOperatorDrawer(operator)
  } else {
    // show history drawer
    if (number !== 's' && number !== '') {
      let contact = {
        name: name,
        company: company,
        number: number,
        callType: callType,
      }

      store.dispatch.sideDrawer.update({
        isShown: true,
        contentType: 'showContactHistory',
        config: contact,
      })
    }
  }
}

export async function searchDrawerHistoryUser(
  username: string,
  dataBeginSearch: string,
  dateEndSearch: string,
  number: string,
  sort: string,
  pageSize: number = PAGE_SIZE,
) {
  let apiUrl = getHistoryUrl()
  let historycallUrlApiUser =
    apiUrl +
    '/api/historycall/interval/user/' +
    username +
    '/' +
    dataBeginSearch +
    '/' +
    dateEndSearch +
    '/' +
    number +
    '?offset=0&limit=' +
    pageSize +
    '&sort=' +
    sort +
    '&removeLostCalls=false'

  try {
    const { data, status } = await axios.get(historycallUrlApiUser)
    return data
  } catch (error) {
    handleNetworkError(error)
    throw error
  }
}

export async function searchDrawerHistorySwitchboard(
  dataBeginSearch: string,
  dateEndSearch: string,
  number: string,
  sort: string,
  pageSize: number = PAGE_SIZE,
) {
  let apiUrl = getHistoryUrl()
  number = number.trim()
  let historycallUrlApiSwitchboard =
    apiUrl +
    '/api/histcallswitch/interval/' +
    dataBeginSearch +
    '/' +
    dateEndSearch +
    '/' +
    number +
    '?offset=0&limit=' +
    pageSize +
    '&sort=' +
    sort +
    '&removeLostCalls=false'
  try {
    const { data, status } = await axios.get(historycallUrlApiSwitchboard)
    return data
  } catch (error) {
    handleNetworkError(error)
    throw error
  }
}

export const getFilterValues = (currentUsername: string) => {
  const callType =
    loadPreference('historyCallTypeFilter', currentUsername) || DEFAULT_CALL_TYPE_FILTER

  const callDirection =
    loadPreference('historyCallTypeDirection', currentUsername) || DEFAULT_CALL_DIRECTION_FILTER

  const sortBy = loadPreference('historySortTypePreference', currentUsername) || DEFAULT_SORT_BY
  const contentFilter =
    loadPreference('historyContentFilter', currentUsername) || DEFAULT_CONTENT_FILTER
  const queue = loadPreference('historyQueueFilter', currentUsername) || DEFAULT_QUEUE_FILTER

  return { callType, callDirection, sortBy, contentFilter, queue }
}

// The queues of the calls in the interval shown (YYYYMMDD[HHmm]): the whole history of
// a user is too large to be searched every time the history is opened.
export const getHistoryQueues = async (username: string, from: string, to: string) => {
  try {
    const requestUrl = `${getHistoryUrl()}/api/historycall/queues/user/${username}`
    const { data, status } = await axios.get(requestUrl, { params: { from, to } })

    if (status === 200 && Array.isArray(data)) {
      return data
    }

    return []
  } catch (error) {
    handleNetworkError(error)
    throw error
  }
}

export const openAddToPhonebookDrawer = (operator: any) => {
  store.dispatch.sideDrawer.update({
    isShown: true,
    contentType: 'addToPhonebookDrawer',
    config: operator,
  })
}

export const callUser = (user: any, event: any = undefined) => {
  const phoneNumber = user.number
  callPhoneNumber(phoneNumber)

  // stop propagation of click event
  if (event) {
    event.stopPropagation()
  }
}

export const getLastCalls = async (
  username: string,
  dateFrom: string,
  dateTo: string,
  sort: SortTypes = 'time_desc',
): Promise<LastCallsResponse> => {
  try {
    if (sort === 'time_desc') {
      sort = 'time%20desc'
    } else if (sort === 'time_asc') {
      sort = 'time%20asc'
    }

    // skipCount: the panel does not show the total, which costs more than the page
    const requestUrl = `${getHistoryUrl()}/api/historycall/interval/user/${username}/${dateFrom}/${dateTo}?offset=0&limit=15&sort=${sort}&removeLostCalls=false&skipCount=true`
    const { data, status } = await axios.get(requestUrl)

    if (status === 200) {
      return data
    } else {
      throw 'Error retrieving the last calls'
    }
  } catch (error) {
    handleNetworkError(error)
    throw error
  }
}

interface LastCallsRequest {
  username: string
  dateFrom: string
  dateTo: string
  sort: SortTypes
}

// The "Last calls" panel can be mounted twice (side column and drawer) and is
// reloaded at the end of every call and ring: its loads run one at a time and
// the panels that see the same reload share one request.
export const lastCallsLoader = createSerialLoader<LastCallsRequest, LastCallsResponse>(
  ({ username, dateFrom, dateTo, sort }) => getLastCalls(username, dateFrom, dateTo, sort),
)

export const getLastCallsKey = ({ username, dateFrom, dateTo, sort }: LastCallsRequest) =>
  [username, dateFrom, dateTo, sort].join('|')

export const downloadCallRec = async (idRecording: string) => {
  try {
    const requestUrl = `${getHistoryUrl()}/api/historycall/down_callrec/${idRecording}`
    const { data, status } = await axios.get(requestUrl)

    if (status === 200) {
      return data
    } else {
      throw 'Error retrieving recording'
    }
  } catch (error) {
    handleNetworkError(error)
    throw error
  }
}

export const deleteRec = async (idRecording: string) => {
  try {
    const requestUrl = `${getHistoryUrl()}/api/historycall/delete_callrec`
    const { data, status } = await axios.post(requestUrl, { id: idRecording })

    if (status === 200) {
      return data
    } else {
      throw 'Error removing recording'
    }
  } catch (error) {
    handleNetworkError(error)
    throw error
  }
}

export interface CallTypes {
  time: number
  channel: string
  dstchannel: string
  uniqueid: string
  linkedid: string
  userfield: string
  duration: number
  billsec: number
  disposition: string
  normalized_disposition?: string
  dcontext: string
  lastapp?: string
  lastdata?: string
  recordingfile: string
  cnum: string
  cnam: string
  ccompany: string
  src: string
  dst: string
  dst_cnam: string
  dst_ccompany: string
  clid: string
  direction: 'in' | 'out'
  queue: string
  queue_name?: string
  answered_by_num?: string
  reached_voicemail?: boolean
  has_voicemail_message?: boolean
  voicemail_message_id?: string
  interactions?: CallTypes[]
  interactionsCount?: number
  ringGroupName?: string
  ringGroupNum?: string
  queueName?: string
}

export interface LastCallsResponse {
  // null when the request asked to skip it
  count: number | null
  rows: CallTypes[]
}

export type SortTypes = 'time_desc' | 'time_asc' | string

type CallDispositionLike = {
  disposition?: string
  normalized_disposition?: string
}

type CallVoicemailLike = {
  has_voicemail_message?: boolean
}

export const getNormalizedDisposition = (call?: CallDispositionLike) =>
  call?.normalized_disposition || call?.disposition || ''

/**
 * Collapses the legs of a call into a single entry, keeping one row per linkedid.
 *
 * The last-calls lists read the legacy history API directly (they do not go through
 * the middleware, which groups calls for the history page), and that API now returns
 * every leg of a call — including the members a queue or ring group rang before
 * someone answered. Without this they would show up as extra rows for the same call.
 *
 * The kept leg mirrors the middleware's choice: the last one that answered, so the
 * entry reflects who the call ended up with; otherwise the earliest leg.
 */
export function collapseCallsByLinkedid<
  T extends CallDispositionLike & { linkedid?: string; time?: number | string },
>(
  calls: T[],
): T[] {
  const order: string[] = []
  const chosen = new Map<string, T>()
  const standalone: T[] = []

  calls.forEach((call) => {
    const key = call?.linkedid
    if (!key) {
      // No linkedid: nothing to group it with, keep it as its own entry.
      standalone.push(call)
      order.push(`standalone:${standalone.length - 1}`)
      return
    }
    const current = chosen.get(key)
    if (!current) {
      chosen.set(key, call)
      order.push(key)
      return
    }
    const currentAnswered = isCallAnswered(current)
    const callAnswered = isCallAnswered(call)
    const isLater = Number(call?.time ?? 0) > Number(current?.time ?? 0)
    if ((callAnswered && !currentAnswered) || (callAnswered === currentAnswered && callAnswered && isLater)) {
      chosen.set(key, call)
    }
  })

  return order.map((key) =>
    key.startsWith('standalone:') ? standalone[Number(key.split(':')[1])] : (chosen.get(key) as T),
  )
}

export const isCallAnswered = (call?: CallDispositionLike) =>
  isAnsweredDisposition(getNormalizedDisposition(call))

export const hasVoicemailMessage = (call?: CallVoicemailLike) =>
  call?.has_voicemail_message === true

/**
 * Returns the effective display name for a call party.
 * Returns empty string when the name field is identical to the phone number,
 * which happens for external calls where the system stores the caller number as CNAM.
 */
export function getEffectiveCnam(
  cnam: string | undefined,
  phoneNumber: string | undefined,
): string {
  const name = cnam?.trim() ?? ''
  const number = phoneNumber?.trim() ?? ''
  return name !== '' && name !== '-' && name !== number ? name : ''
}
