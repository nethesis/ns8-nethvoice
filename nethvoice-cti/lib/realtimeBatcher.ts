// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Batches the high frequency realtime events received from the phone island
 * (extension updates, conversations, main presence, queue and queue member updates)
 * and applies them to the store with one dispatch per slice per flush.
 *
 * On a big installation every extenUpdate of any extension reached the store
 * with two dispatches, each one creating a new operators slice and rendering
 * most of the tree. Here the events are kept in maps (last value per key wins)
 * and applied every FLUSH_DELAY_MS; values equal to the ones in the store are
 * dropped, so an unchanged slice keeps its reference and nothing renders.
 *
 * This module has no dependency on the store, see lib/realtimeUpdates.ts for the
 * instance used by the application.
 */

import { isEqual } from 'lodash'

export const REALTIME_FLUSH_DELAY_MS = 250

interface RealtimeBatcherOptions {
  getState: () => any
  dispatch: any
  delayMs?: number
}

// the events received while a snapshot of the operators is loaded (last value per key)
interface RealtimeTracker {
  extensions: Map<string, Record<string, any>>
  mainPresence: Map<string, string>
}

/**
 * The conversations of an operator: the ones of each of its extensions, in the order of
 * its endpoints. The conversations of the extensions in the store are the only source:
 * extension updates and conversation events of phone island update them one extension
 * at a time (also with an empty list), and the operator ones are derived from them here
 * and in buildOperators.
 */
export const operatorConversations = (
  operator: any,
  getExtension: (extenNumber: string) => any,
) => {
  const list: any[] = []
  ;(operator?.endpoints?.extension || []).forEach((ext: any) => {
    const conversations = ext?.id ? getExtension(ext.id)?.conversations : null
    if (conversations) {
      Object.values(conversations).forEach((conversation) => list.push(conversation))
    }
  })
  return list
}

// an operator without conversations can have no list (see buildOperators)
const sameConversations = (current: any, list: any[]) =>
  list.length === 0 ? !Array.isArray(current) || current.length === 0 : isEqual(current, list)

export interface RealtimeBatcherStats {
  flushes: number
  dispatches: number
}

// two connected calls lists are equal if they reference the same conversations
const sameConnectedCalls = (a: any[] | undefined, b: any[]) => {
  if (!Array.isArray(a)) {
    return b.length === 0 && (a === undefined || a === null || isEqual(a, {}))
  }
  if (a.length !== b.length) {
    return false
  }
  return a.every(
    (call: any, i: number) =>
      call?.operatorUsername === b[i]?.operatorUsername &&
      (call?.conversation === b[i]?.conversation ||
        isEqual(call?.conversation, b[i]?.conversation)),
  )
}

export const createRealtimeBatcher = ({
  getState,
  dispatch,
  delayMs = REALTIME_FLUSH_DELAY_MS,
}: RealtimeBatcherOptions) => {
  // extension number -> fields of the extension (merged, last value wins)
  let pendingExtensions = new Map<string, Record<string, any>>()
  // operator username -> main presence
  let pendingMainPresence = new Map<string, string>()
  // queue id -> { queueData, seq }
  let pendingQueues = new Map<string, { queueData: any; seq: number }>()
  // queue id + member -> { memberData, seq }
  let pendingQueueMembers = new Map<string, { memberData: any; seq: number }>()
  let seq = 0
  // the newest main presence of each operator (operator username -> presence and order
  // number of its event or request), see presenceToStore
  let presenceSeq = 0
  const newestPresence = new Map<string, { seq: number; mainPresence: string }>()
  let timer: ReturnType<typeof setTimeout> | null = null
  const trackers = new Set<RealtimeTracker>()
  const stats: RealtimeBatcherStats = { flushes: 0, dispatches: 0 }

  const schedule = () => {
    if (timer === null) {
      timer = setTimeout(flush, delayMs)
    }
  }

  const hasPending = () =>
    pendingExtensions.size > 0 ||
    pendingMainPresence.size > 0 ||
    pendingQueues.size > 0 ||
    pendingQueueMembers.size > 0

  const enqueueExtenUpdate = (extenNumber: string, extension: Record<string, any>) => {
    if (extenNumber === undefined || extenNumber === null || extenNumber === '' || !extension) {
      return
    }
    if (extension.conversations === undefined && 'conversations' in extension) {
      // no conversations in the event: keep the known ones
      extension = { ...extension }
      delete extension.conversations
    }
    const merge = (target: Map<string, Record<string, any>>) => {
      const previous = target.get(extenNumber)
      target.set(extenNumber, previous ? { ...previous, ...extension } : { ...extension })
    }
    merge(pendingExtensions)
    trackers.forEach((tracker) => merge(tracker.extensions))
    schedule()
  }

  /**
   * The conversations of one extension of an operator: they replace the ones of that
   * extension. Without the extension they are all the conversations of the operator: each
   * extension of the operator gets its own (by owner), the others none.
   */
  const enqueueConversations = (operatorName: string, conversations: any, exten?: string) => {
    if (!operatorName) {
      return
    }
    if (exten !== undefined && exten !== null && exten !== '') {
      enqueueExtenUpdate(exten, { conversations: conversations || {} })
      return
    }
    const operatorsState = getState()?.operators || {}
    const operator =
      operatorsState.userEndpoints?.[operatorName] || operatorsState.operators?.[operatorName]
    const byExtension: Record<string, Record<string, any>> = {}
    ;(operator?.endpoints?.extension || []).forEach((ext: any) => {
      if (ext?.id) {
        byExtension[ext.id] = {}
      }
    })
    Object.entries(conversations || {}).forEach(([id, conversation]: [string, any]) => {
      const owner = conversation?.owner
      if (owner) {
        byExtension[owner] = byExtension[owner] || {}
        byExtension[owner][id] = conversation
      }
    })
    Object.entries(byExtension).forEach(([extenNumber, extenConversations]) =>
      enqueueExtenUpdate(extenNumber, { conversations: extenConversations }),
    )
  }

  const queueMainPresence = (operatorName: string, mainPresence: string) => {
    pendingMainPresence.set(operatorName, mainPresence)
    trackers.forEach((tracker) => tracker.mainPresence.set(operatorName, mainPresence))
    schedule()
  }

  const enqueueMainPresence = (operatorName: string, mainPresence: string) => {
    if (!operatorName) {
      return
    }
    // newer than the presence of the requests started until now
    newestPresence.set(operatorName, { seq: ++presenceSeq, mainPresence })
    queueMainPresence(operatorName, mainPresence)
  }

  /**
   * Call when a request that returns the main presence of operators starts (user info,
   * user endpoints): the returned number tells it from the presence events and the
   * requests that follow it, see presenceToStore.
   */
  const startPresenceRead = () => ++presenceSeq

  /**
   * The main presence of an operator to store from the response of a request started
   * with startPresenceRead(): the one of the response, or the newest one if a presence
   * event of the operator arrived, or the response of a request started later was
   * received, while it was pending. The server does not send an unchanged presence again,
   * so an older one would stay. The presence of the response, when it is the newest, is
   * also applied to the operators and to the user (see flushOperators), so that all the
   * stores show it whatever request stores the response.
   */
  const presenceToStore = (operatorName: string, read: number, mainPresence: string) => {
    if (!operatorName || mainPresence === undefined || mainPresence === null) {
      return mainPresence
    }
    const newest = newestPresence.get(operatorName)
    if (newest && newest.seq > read) {
      return newest.mainPresence
    }
    newestPresence.set(operatorName, { seq: read, mainPresence })
    queueMainPresence(operatorName, mainPresence)
    return mainPresence
  }

  /**
   * Records the operators events received from now on. A snapshot of the operators
   * requested now can be older than some of them: replay() applies them again on top
   * of the snapshot, after it is stored (the last value of each key is the newest).
   */
  const track = () => {
    const tracker: RealtimeTracker = {
      extensions: new Map(),
      mainPresence: new Map(),
    }
    trackers.add(tracker)
    const stop = () => {
      trackers.delete(tracker)
    }
    const replay = () => {
      stop()
      tracker.extensions.forEach((extension, extenNumber) =>
        enqueueExtenUpdate(extenNumber, extension),
      )
      // already counted as presence events when they arrived
      tracker.mainPresence.forEach((presence, operatorName) =>
        queueMainPresence(operatorName, presence),
      )
      flush()
      // the snapshot can have changed the conversations of the operators without events
      syncConnectedCalls()
    }
    return { stop, replay }
  }

  const enqueueQueueUpdate = (queueId: string, queueData: any) => {
    if (!queueId || !queueData) {
      return
    }
    pendingQueues.set(queueId, { queueData, seq: ++seq })
    schedule()
  }

  const enqueueQueueMember = (memberData: any) => {
    if (!memberData) {
      return
    }
    pendingQueueMembers.set(`${memberData.queue}\u0000${memberData.member}`, {
      memberData,
      seq: ++seq,
    })
    schedule()
  }

  const doDispatch = (fn: () => void) => {
    stats.dispatches++
    fn()
  }

  const flushOperators = (
    extensions: Map<string, Record<string, any>>,
    mainPresence: Map<string, string>,
  ) => {
    const operatorsState = getState()?.operators || {}
    const storeExtensions = operatorsState.extensions || {}
    const storeOperators = operatorsState.operators || {}
    const storeUserEndpoints = operatorsState.userEndpoints || {}
    const batch: any = { extensions: {}, conversations: {}, mainPresence: {} }
    // operators with conversations in the events: derived again from their extensions
    const touchedOperators = new Set<string>()
    let changed = false

    // keep only the fields that changed and exist in the extension (as updateExten does)
    extensions.forEach((extension, extenNumber) => {
      const current = storeExtensions[extenNumber]
      if (!current) {
        return
      }
      let patch: Record<string, any> | null = null
      for (const prop in extension) {
        if (
          Object.prototype.hasOwnProperty.call(extension, prop) &&
          Object.prototype.hasOwnProperty.call(current, prop) &&
          !isEqual(current[prop], extension[prop])
        ) {
          patch = patch || {}
          patch[prop] = extension[prop]
        }
      }
      if (patch) {
        batch.extensions[extenNumber] = patch
        changed = true
      }
      // also when unchanged: the operator can be out of step with its extensions
      if (Object.prototype.hasOwnProperty.call(extension, 'conversations')) {
        const username = current.username || extension.username
        if (username) {
          touchedOperators.add(username)
        }
      }
    })

    if (touchedOperators.size > 0) {
      // the extensions as they are after this batch
      const extensionAfter = (extenNumber: string) => {
        const patch = batch.extensions[extenNumber]
        return patch ? { ...storeExtensions[extenNumber], ...patch } : storeExtensions[extenNumber]
      }
      touchedOperators.forEach((operatorName) => {
        const op = storeOperators[operatorName]
        if (!op) {
          return
        }
        const list = operatorConversations(op, extensionAfter)
        if (!sameConversations(op.conversations, list)) {
          batch.conversations[operatorName] = list
          changed = true
        }
      })
    }

    // the main presence of the operators and of the user endpoints they are built from:
    // always the newest one, also for the events of a tracker replayed after a newer
    // presence (see presenceToStore)
    const state = getState() || {}
    const currentUser = state.user?.username || state.authentication?.username
    mainPresence.forEach((queued, operatorName) => {
      const presence = newestPresence.get(operatorName)?.mainPresence ?? queued
      if (
        operatorName === currentUser &&
        state.user &&
        state.user.mainPresence !== presence &&
        dispatch.user?.updateMainPresence
      ) {
        // the top bar shows the same presence
        doDispatch(() => dispatch.user.updateMainPresence(presence))
      }
      const op = storeOperators[operatorName]
      const userEndpoint = storeUserEndpoints[operatorName]
      if (
        (op && op.mainPresence !== presence) ||
        (userEndpoint && userEndpoint.mainPresence !== presence)
      ) {
        batch.mainPresence[operatorName] = presence
        changed = true
      }
    })

    if (changed) {
      doDispatch(() => dispatch.operators.applyRealtimeBatch(batch))
    }
    return touchedOperators.size > 0
  }

  /**
   * Sets the connected calls of the queues of both stores from the conversations of all
   * operators (each store only for the queues it holds), dispatching only the changes.
   */
  const syncConnectedCalls = () => {
    const state = getState() || {}
    const operators = state.operators?.operators || {}
    const callsByQueue: Record<string, any[]> = {}
    Object.values(operators).forEach((operator: any) => {
      ;(operator?.conversations || []).forEach((conversation: any) => {
        if (conversation?.throughQueue && conversation?.connected && conversation?.queueId) {
          callsByQueue[conversation.queueId] = callsByQueue[conversation.queueId] || []
          callsByQueue[conversation.queueId].push({
            conversation,
            operatorUsername: operator?.username,
          })
        }
      })
    })

    const diffConnectedCalls = (queuesStore: any) => {
      const changedQueues: Record<string, any[]> = {}
      let anyChange = false
      for (const queueId in queuesStore) {
        // queues are stored by id and conversations reference them by the same id
        const calls = callsByQueue[queueId] || []
        if (!sameConnectedCalls(queuesStore[queueId]?.connectedCalls, calls)) {
          changedQueues[queueId] = calls
          anyChange = true
        }
      }
      return anyChange ? changedQueues : null
    }

    const queuesChanges = diffConnectedCalls(state.queues?.queues || {})
    if (queuesChanges) {
      doDispatch(() => dispatch.queues.setConnectedCallsBatch(queuesChanges))
    }
    const queueManagerChanges = diffConnectedCalls(getState()?.queueManagerQueues?.queues || {})
    if (queueManagerChanges) {
      doDispatch(() => dispatch.queueManagerQueues.setConnectedCallsBatch(queueManagerChanges))
    }
  }

  const flushQueues = (
    queuesToProcess: Map<string, { queueData: any; seq: number }>,
    membersToProcess: Map<string, { memberData: any; seq: number }>,
    conversationsReceived: boolean,
  ) => {
    const state = getState() || {}
    const operators = state.operators?.operators || {}
    const username = state.authentication?.username
    const mainextension = state.user?.mainextension
    const knownQueues = state.queues?.queues || {}
    const knownQueueManagerQueues = state.queueManagerQueues?.queues || {}

    // queue updates (same rules of the previous per event handler: each store is
    // updated only for the queues it already holds, independently of the other one)
    const queuesPayloads: any[] = []
    const queueManagerPayloads: any[] = []
    // the seq of the queue update applied to each store
    const queuesApplied = new Map<string, number>()
    const queueManagerApplied = new Map<string, number>()
    queuesToProcess.forEach(({ queueData, seq: queueSeq }, queueId) => {
      if (knownQueues[queueId]) {
        queuesPayloads.push({ queueData, username, mainextension, operators })
        queuesApplied.set(queueId, queueSeq)
      }
      if (knownQueueManagerQueues[queueId]) {
        queueManagerPayloads.push({ queueData, username, mainextension, operators })
        queueManagerApplied.set(queueId, queueSeq)
      }
    })
    if (queuesPayloads.length) {
      doDispatch(() => dispatch.queues.processQueueBatch(queuesPayloads))
    }
    if (queueManagerPayloads.length) {
      doDispatch(() => dispatch.queueManagerQueues.processQueueBatch(queueManagerPayloads))
    }

    // queue member updates: a member update older than a full update of its queue in
    // the same batch is already included in that update, but only in the stores that
    // received it (a queue of the queue manager may be missing from the queues store)
    const queuesMembers: any[] = []
    const queueManagerMembers: any[] = []
    membersToProcess.forEach(({ memberData, seq: memberSeq }) => {
      const queuesSeq = queuesApplied.get(memberData?.queue)
      if (queuesSeq === undefined || memberSeq > queuesSeq) {
        queuesMembers.push(memberData)
      }
      const queueManagerSeq = queueManagerApplied.get(memberData?.queue)
      if (queueManagerSeq === undefined || memberSeq > queueManagerSeq) {
        queueManagerMembers.push(memberData)
      }
    })
    if (queuesMembers.length) {
      doDispatch(() => dispatch.queues.setQueueMemberBatch(queuesMembers))
    }
    if (queueManagerMembers.length) {
      doDispatch(() => dispatch.queueManagerQueues.setQueueMemberBatch(queueManagerMembers))
    }

    // connected calls of the queues, computed from the conversations of all operators
    if (conversationsReceived) {
      syncConnectedCalls()
    }
  }

  // apply all the pending events to the store
  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (!hasPending()) {
      return
    }

    const extensions = pendingExtensions
    const mainPresence = pendingMainPresence
    const queuesToProcess = pendingQueues
    const membersToProcess = pendingQueueMembers
    pendingExtensions = new Map()
    pendingMainPresence = new Map()
    pendingQueues = new Map()
    pendingQueueMembers = new Map()
    stats.flushes++

    let conversationsReceived = false
    try {
      conversationsReceived = flushOperators(extensions, mainPresence)
    } catch (e) {
      console.error('[realtime-batcher] operators flush failed', e)
    }
    try {
      flushQueues(queuesToProcess, membersToProcess, conversationsReceived)
    } catch (e) {
      console.error('[realtime-batcher] queues flush failed', e)
    }
  }

  // drop the pending events without applying them
  const reset = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    pendingExtensions = new Map()
    pendingMainPresence = new Map()
    pendingQueues = new Map()
    pendingQueueMembers = new Map()
    trackers.clear()
    newestPresence.clear()
  }

  return {
    enqueueExtenUpdate,
    enqueueConversations,
    enqueueMainPresence,
    startPresenceRead,
    presenceToStore,
    enqueueQueueUpdate,
    enqueueQueueMember,
    track,
    flush,
    syncConnectedCalls,
    reset,
    hasPending,
    stats,
  }
}

export type RealtimeBatcher = ReturnType<typeof createRealtimeBatcher>
