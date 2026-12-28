// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(/^\.\/\w+$/.test(specifier) ? `${specifier}.ts` : specifier, context),
})

const { createNotificationSync, initialNotificationsState } = await import(
  '../lib/notificationSync.ts'
)

const item = (id, over = {}) => ({
  id,
  type: 'missed_call',
  data: { number: '0000000001', name: '' },
  created_at: new Date(Date.UTC(2026, 11, 24, 8, id)).toISOString(),
  read: false,
  ...over,
})

const page = (notifications, over = {}) => ({
  notifications,
  unread_count: notifications.filter(({ read }) => !read).length,
  next_cursor: '',
  ...over,
})

const event = (action, unread_count, notification) => ({
  action,
  unread_count,
  notification,
  alert: false,
})

const types = (over = {}) => ({
  missed_call: { enabled: true, alert: true },
  voicemail: { enabled: true, alert: true },
  summary_ready: { enabled: true, alert: true },
  transcription_ready: { enabled: false, alert: true },
  ...over,
})

const withoutSummaries = () => types({ summary_ready: { enabled: false, alert: true } })

const preferences = (over = {}) => ({
  types: types(),
  missed_call_groups: true,
  missed_call_queues: true,
  hide_details: false,
  mute_in_dnd: true,
  quiet_hours: { enabled: false, start: '', end: '' },
  ...over,
})

const changing = (over) => (current) => ({ ...current, ...over })

const httpError = (status) => Object.assign(new Error('failed'), { response: { status } })

const settle = () => new Promise((resolve) => setImmediate(resolve))

const setup = () => {
  const calls = []
  const errors = []
  let state = initialNotificationsState
  const request =
    (name) =>
    (...args) =>
      new Promise((resolve, reject) => {
        const answer = (finish) => async (value) => {
          finish(value)
          await settle()
        }
        calls.push({ name, args, resolve: answer(resolve), reject: answer(reject) })
      })
  const api = Object.fromEntries(
    [
      'getNotifications',
      'setNotificationRead',
      'markAllNotificationsRead',
      'removeNotification',
      'removeAllNotifications',
      'getNotificationPreferences',
      'saveNotificationPreferences',
    ].map((name) => [name, request(name)]),
  )
  const sync = createNotificationSync({
    api,
    update: (next) => {
      state = next
    },
    onError: (kind) => errors.push(kind),
  })
  return {
    sync,
    calls,
    errors,
    get state() {
      return state
    },
    get ids() {
      return state.items.map(({ id }) => id)
    },
    get read() {
      return state.items.filter(({ read }) => read).map(({ id }) => id)
    },
    last: () => calls[calls.length - 1],
  }
}

const loaded = async (answer) => {
  const center = setup()
  center.sync.load()
  await center.last().resolve(answer)
  return center
}

test('the list, the counter and the cursor come from the server', async () => {
  const center = setup()
  center.sync.load()
  assert.equal(center.state.status, 'loading')
  assert.deepEqual(center.last().args, [{ category: 'all' }])
  await center.last().resolve(page([item(2), item(1)], { unread_count: 9, next_cursor: 'c1' }))
  assert.deepEqual(center.ids, [2, 1])
  assert.equal(center.state.unreadCount, 9)
  assert.equal(center.state.nextCursor, 'c1')
  assert.equal(center.state.status, 'ready')
})

test('a failed list sets the error status without a message, and can be retried', async () => {
  const center = setup()
  center.sync.load()
  await center.last().reject(httpError(500))
  assert.equal(center.state.status, 'error')
  assert.deepEqual(center.errors, [])
  center.sync.load()
  assert.equal(center.state.status, 'loading')
  await center.last().resolve(page([item(1)]))
  assert.equal(center.state.status, 'ready')
})

test('reading the list again keeps the current one visible until the answer', async () => {
  const center = await loaded(page([item(1)]))
  center.sync.load()
  assert.equal(center.state.status, 'ready')
  assert.deepEqual(center.ids, [1])
  await center.last().resolve(page([item(3), item(2)]))
  assert.deepEqual(center.ids, [3, 2])
})

test('a list read again before the first answer includes what was created meanwhile', async () => {
  for (const olderFirst of [true, false]) {
    const center = setup()
    center.sync.load()
    const older = center.last()
    center.sync.load()
    const newer = center.last()
    assert.equal(center.calls.length, 2)
    assert.equal(center.state.status, 'loading')
    if (olderFirst) {
      await older.resolve(page([item(1)]))
    }
    await newer.resolve(page([item(2), item(1)]))
    if (!olderFirst) {
      await older.resolve(page([item(1)]))
    }
    assert.deepEqual(center.ids, [2, 1])
    assert.equal(center.state.unreadCount, 2)
    assert.equal(center.state.status, 'ready')
  }
})

test('reading again after an error does not go back to loading when there are items', async () => {
  const center = await loaded(page([item(1)]))
  center.sync.load()
  await center.last().reject(httpError(500))
  assert.equal(center.state.status, 'error')
  center.sync.load()
  assert.equal(center.state.status, 'error')
  assert.deepEqual(center.ids, [1])
  await center.last().resolve(page([item(2), item(1)]))
  assert.deepEqual(center.ids, [2, 1])
  assert.equal(center.state.status, 'ready')
})

test('an event updates the list and takes the counter from the server', async () => {
  const center = await loaded(page([item(1)], { unread_count: 5 }))
  center.sync.handleEvent(event('created', 7, item(2)))
  assert.deepEqual(center.ids, [2, 1])
  assert.equal(center.state.unreadCount, 7)
})

test('an event out of the category only updates the counter', async () => {
  const center = await loaded(page([]))
  center.sync.setCategory('voicemail')
  await center.last().resolve(page([]))
  center.sync.handleEvent(event('created', 1, item(1)))
  assert.deepEqual(center.ids, [])
  assert.equal(center.state.unreadCount, 1)
})

test('a notification arrived during a list request survives an older answer', async () => {
  const center = setup()
  center.sync.load()
  center.sync.handleEvent(event('created', 2, item(2)))
  await center.last().resolve(page([item(1)]))
  assert.deepEqual(center.ids, [2, 1])
  assert.equal(center.state.unreadCount, 2)
})

test('changes and removals received during a list request are not undone by an older answer', async () => {
  const center = await loaded(page([item(3), item(2), item(1)]))
  center.sync.load()
  center.sync.handleEvent(event('updated', 2, item(3, { read: true })))
  center.sync.handleEvent(event('removed', 1, item(2)))
  await center.last().resolve(page([item(3), item(2), item(1)]))
  assert.deepEqual(center.ids, [3, 1])
  assert.deepEqual(center.read, [3])
  assert.equal(center.state.unreadCount, 1)
})

test('a list cleared during a request stays empty, without more pages', async () => {
  const center = await loaded(page([item(2), item(1)], { next_cursor: 'c1' }))
  center.sync.load()
  center.sync.handleEvent(event('cleared', 0))
  assert.equal(center.state.nextCursor, '')
  await center.last().resolve(page([item(2), item(1)], { next_cursor: 'c1' }))
  assert.deepEqual(center.ids, [])
  assert.equal(center.state.nextCursor, '')
  assert.equal(center.state.unreadCount, 0)
})

test('changing category empties the list and ignores the answer of the previous one', async () => {
  const center = await loaded(page([item(1)], { unread_count: 4, next_cursor: 'c1' }))
  center.sync.setCategory('calls')
  const calls = center.last()
  center.sync.setCategory('voicemail')
  const voicemail = center.last()
  assert.deepEqual(voicemail.args, [{ category: 'voicemail' }])
  assert.deepEqual(center.ids, [])
  assert.equal(center.state.nextCursor, '')
  assert.equal(center.state.status, 'loading')
  assert.equal(center.state.unreadCount, 4)
  await voicemail.resolve(page([item(5, { type: 'voicemail' })]))
  await calls.resolve(page([item(1)]))
  assert.deepEqual(center.ids, [5])
  assert.equal(center.state.category, 'voicemail')
})

test('a late failure of the previous category does not set the error status', async () => {
  const center = await loaded(page([]))
  center.sync.setCategory('calls')
  const calls = center.last()
  center.sync.setCategory('ai')
  await center.last().resolve(page([]))
  await calls.reject(httpError(500))
  assert.equal(center.state.status, 'ready')
})

test('choosing the current category again reads the list only after an error', async () => {
  const center = await loaded(page([]))
  center.sync.setCategory('all')
  assert.equal(center.calls.length, 1)
  center.sync.load()
  await center.last().reject(httpError(500))
  center.sync.setCategory('all')
  assert.equal(center.calls.length, 3)
})

test('more notifications are appended without duplicates and in order', async () => {
  const center = await loaded(page([item(9), item(8)], { next_cursor: 'c1' }))
  center.sync.handleEvent(event('created', 3, item(3)))
  center.sync.loadMore()
  assert.deepEqual(center.last().args, [{ category: 'all', cursor: 'c1' }])
  assert.equal(center.state.status, 'ready')
  await center.last().resolve(page([item(8), item(7), item(3), item(2)], { next_cursor: 'c2' }))
  assert.deepEqual(center.ids, [9, 8, 7, 3, 2])
  assert.equal(center.state.nextCursor, 'c2')
})

test('events received while loading more are applied to the new page too', async () => {
  const center = await loaded(page([item(9)], { next_cursor: 'c1' }))
  center.sync.loadMore()
  center.sync.handleEvent(event('removed', 4, item(8)))
  center.sync.handleEvent(event('updated', 3, item(7, { read: true })))
  center.sync.handleEvent(event('created', 4, item(10)))
  await center.last().resolve(page([item(8), item(7)], { unread_count: 5 }))
  assert.deepEqual(center.ids, [10, 9, 7])
  assert.deepEqual(center.read, [7])
  assert.equal(center.state.unreadCount, 4)
})

test('only one page is requested at a time, and none after the last one', async () => {
  const center = await loaded(page([item(9)], { next_cursor: 'c1' }))
  center.sync.loadMore()
  center.sync.loadMore()
  assert.equal(center.calls.length, 2)
  await center.last().resolve(page([item(8)]))
  center.sync.loadMore()
  assert.equal(center.calls.length, 2)
})

test('a page of another category or of an older list is dropped', async () => {
  for (const change of [(sync) => sync.setCategory('calls'), (sync) => sync.load()]) {
    const center = await loaded(page([item(9)], { next_cursor: 'c1' }))
    center.sync.loadMore()
    const more = center.last()
    change(center.sync)
    await center.last().resolve(page([item(20)], { next_cursor: 'c20' }))
    await more.resolve(page([item(8)], { next_cursor: 'c2' }))
    assert.deepEqual(center.ids, [20])
    assert.equal(center.state.nextCursor, 'c20')
  }
})

test('a failed page keeps the list, shows an error and can be requested again', async () => {
  const center = await loaded(page([item(9)], { next_cursor: 'c1' }))
  center.sync.loadMore()
  await center.last().reject(httpError(500))
  assert.deepEqual(center.errors, ['list'])
  assert.deepEqual(center.ids, [9])
  assert.equal(center.state.status, 'ready')
  center.sync.loadMore()
  assert.equal(center.calls.length, 3)
})

test('reading a notification is shown at once, the counter waits for the server', async () => {
  const center = await loaded(page([item(2), item(1)]))
  const done = center.sync.setRead(1, true)
  assert.deepEqual(center.read, [1])
  assert.equal(center.state.unreadCount, 2)
  assert.deepEqual(center.last().args, [1, true])
  center.sync.handleEvent(event('updated', 1, item(1, { read: true })))
  await center.last().resolve()
  assert.equal(await done, true)
  assert.deepEqual(center.read, [1])
  assert.equal(center.state.unreadCount, 1)
})

test('a failed change is undone with an error and keeps what arrived meanwhile', async () => {
  const changes = {
    read: (sync) => sync.setRead(1, true),
    readAll: (sync) => sync.markAllRead(),
    remove: (sync) => sync.remove(1),
    removeAll: (sync) => sync.removeAll(),
  }
  for (const [kind, change] of Object.entries(changes)) {
    const center = await loaded(page([item(2), item(1)], { next_cursor: 'c1' }))
    const done = change(center.sync)
    center.sync.handleEvent(event('created', 3, item(3)))
    await center.last().reject(httpError(500))
    assert.equal(await done, false)
    assert.deepEqual(center.ids, [3, 2, 1], kind)
    assert.deepEqual(center.read, [], kind)
    assert.equal(center.state.nextCursor, 'c1', kind)
    assert.equal(center.state.unreadCount, 3, kind)
    assert.deepEqual(center.errors, [kind])
  }
})

test('marking as unread has its own error', async () => {
  const center = await loaded(page([item(1, { read: true })]))
  center.sync.setRead(1, false)
  assert.deepEqual(center.read, [])
  await center.last().reject(httpError(500))
  assert.deepEqual(center.read, [1])
  assert.deepEqual(center.errors, ['unread'])
})

test('a failed change does not undo another one on the same notification', async () => {
  const center = await loaded(page([item(1)]))
  center.sync.setRead(1, true)
  const read = center.last()
  center.sync.remove(1)
  await center.last().resolve()
  await read.reject(httpError(500))
  assert.deepEqual(center.ids, [])
})

test('a notification that no longer exists is removed without an error', async () => {
  for (const change of [(sync) => sync.remove(1), (sync) => sync.setRead(1, true)]) {
    const center = await loaded(page([item(2), item(1)]))
    const done = change(center.sync)
    await center.last().reject(httpError(404))
    assert.equal(await done, true)
    assert.deepEqual(center.ids, [2])
    assert.deepEqual(center.errors, [])
  }
})

test('a missing route is an error for the changes of the whole list', async () => {
  const center = await loaded(page([item(1)]))
  center.sync.removeAll()
  await center.last().reject(httpError(404))
  assert.deepEqual(center.ids, [1])
  assert.deepEqual(center.errors, ['removeAll'])
})

test('a list requested before a change does not undo it', async () => {
  const center = await loaded(page([item(2), item(1)]))
  center.sync.load()
  const list = center.last()
  center.sync.setRead(2, true)
  await center.last().resolve()
  center.sync.remove(1)
  const removal = center.last()
  await list.resolve(page([item(2), item(1)]))
  assert.deepEqual(center.ids, [2])
  assert.deepEqual(center.read, [2])
  await removal.resolve()
  assert.deepEqual(center.ids, [2])
})

test('what arrives while all are read or removed stays as it arrived', async () => {
  for (const [change, expected] of [
    [(sync) => sync.markAllRead(), [2, 1]],
    [(sync) => sync.removeAll(), [2]],
  ]) {
    const center = await loaded(page([item(1)], { next_cursor: 'c1' }))
    change(center.sync)
    center.sync.handleEvent(event('created', 2, item(2)))
    await center.last().resolve()
    assert.deepEqual(center.ids, expected)
    assert.equal(center.state.items[0].read, false)
  }
})

test('removing all hides the other pages at once', async () => {
  const center = await loaded(page([item(2), item(1)], { next_cursor: 'c1' }))
  center.sync.loadMore()
  const more = center.last()
  center.sync.removeAll()
  assert.deepEqual(center.ids, [])
  assert.equal(center.state.nextCursor, '')
  await center.last().resolve()
  await more.resolve(page([item(0)], { next_cursor: 'c2' }))
  assert.deepEqual(center.ids, [])
  assert.equal(center.state.nextCursor, '')
})

test('a newer change from another client wins over the end of a local one', async () => {
  const center = await loaded(page([item(1)]))
  center.sync.setRead(1, true)
  center.sync.handleEvent(event('updated', 0, item(1, { read: true })))
  center.sync.handleEvent(event('updated', 1, item(1)))
  await center.last().resolve()
  assert.deepEqual(center.read, [])
})

test('after a reset nothing of the previous user comes back', async () => {
  for (const finish of [
    (call) => call.resolve(page([item(1)])),
    (call) => call.reject(httpError(500)),
  ]) {
    const center = await loaded(page([item(1)], { next_cursor: 'c1' }))
    center.sync.loadPreferences()
    await center.last().resolve(preferences())
    center.sync.setRead(1, true)
    center.sync.savePreferences(changing({ hide_details: true }))
    center.sync.loadPreferences()
    center.sync.setCategory('calls')
    const pending = center.calls.slice(2)
    assert.equal(pending.length, 4)
    center.sync.reset()
    assert.deepEqual(center.state, initialNotificationsState)
    center.sync.handleEvent(event('created', 3, item(3)))
    for (const call of pending) {
      await finish(call)
    }
    assert.deepEqual(center.state, initialNotificationsState)
    assert.deepEqual(center.errors, [])
  }
})

test('requests of the previous user do not disturb the next one', async () => {
  const center = setup()
  center.sync.load()
  const previous = center.last()
  center.sync.reset()
  center.sync.load()
  await previous.resolve(page([item(1)]))
  assert.deepEqual(center.ids, [])
  assert.equal(center.state.status, 'loading')
  await center.last().resolve(page([item(2)]))
  assert.deepEqual(center.ids, [2])
})

test('preferences that cannot be read stay empty and tell why', async () => {
  const networkError = Object.assign(new Error('Network Error'), { isAxiosError: true })
  for (const [error, expected] of [
    [httpError(500), 'error'],
    [networkError, 'network_error'],
  ]) {
    const center = setup()
    const done = center.sync.loadPreferences()
    await center.last().reject(error)
    assert.equal(await done, expected)
    assert.equal(center.state.preferences, null)
    assert.deepEqual(center.errors, [])
  }
  const center = setup()
  const done = center.sync.loadPreferences()
  await center.last().resolve(preferences())
  assert.equal(await done, 'ready')
})

test('preferences are shown at once and confirmed by the server', async () => {
  const center = setup()
  center.sync.loadPreferences()
  await center.last().resolve(preferences())
  const done = center.sync.savePreferences(changing({ hide_details: true }))
  assert.equal(center.state.preferences.hide_details, true)
  await center.last().resolve(preferences({ hide_details: true, mute_in_dnd: false }))
  assert.equal(await done, true)
  assert.equal(center.state.preferences.mute_in_dnd, false)
})

const withPreferences = async (saved = preferences()) => {
  const center = setup()
  center.sync.loadPreferences()
  await center.last().resolve(saved)
  center.calls.length = 0
  return center
}

test('quick changes are sent one at a time, the last one wins', async () => {
  const center = await withPreferences()
  const first = preferences({ hide_details: true })
  const third = preferences({ hide_details: false, mute_in_dnd: false })
  center.sync.savePreferences(changing({ hide_details: true }))
  center.sync.savePreferences(changing({ mute_in_dnd: false }))
  const done = center.sync.savePreferences(changing({ hide_details: false }))
  assert.equal(center.calls.length, 1)
  await center.last().resolve(first)
  assert.deepEqual(center.state.preferences, third)
  assert.deepEqual(
    center.calls.map(({ args }) => args[0]),
    [first, third],
  )
  await center.last().resolve(third)
  assert.equal(await done, true)
  assert.deepEqual(center.state.preferences, third)
  assert.equal(center.calls.length, 2)
})

test('failed preferences go back to the last saved ones without sending them again', async () => {
  const center = await withPreferences()
  const saved = preferences({ hide_details: true })
  center.sync.savePreferences(changing({ hide_details: true }))
  const done = center.sync.savePreferences(changing({ mute_in_dnd: false }))
  await center.last().resolve(saved)
  await center.last().reject(httpError(500))
  assert.equal(await done, false)
  assert.deepEqual(center.state.preferences, saved)
  assert.deepEqual(center.errors, ['preferences'])
  assert.equal(center.calls.length, 2)
})

test('after a failed change the next read shows a choice made elsewhere', async () => {
  const center = await withPreferences()
  center.sync.savePreferences(changing({ hide_details: true }))
  await center.last().reject(httpError(500))
  center.calls.length = 0

  const elsewhere = preferences({ mute_in_dnd: false, types: withoutSummaries() })
  const done = center.sync.loadPreferences()
  await center.last().resolve(elsewhere)
  assert.equal(await done, 'ready')
  assert.deepEqual(
    center.calls.map(({ name }) => name),
    ['getNotificationPreferences'],
  )
  assert.deepEqual(center.state.preferences, elsewhere)
})

test('a failed change is not reported when the next one saves it', async () => {
  const center = await withPreferences()
  const last = preferences({ hide_details: true, mute_in_dnd: false })
  center.sync.savePreferences(changing({ hide_details: true }))
  const done = center.sync.savePreferences(changing({ mute_in_dnd: false }))
  await center.last().reject(httpError(500))
  assert.deepEqual(center.state.preferences, last)
  assert.deepEqual(center.last().args, [last])
  await center.last().resolve(last)
  assert.equal(await done, true)
  assert.equal(center.calls.length, 2)
  assert.deepEqual(center.state.preferences, last)
  assert.deepEqual(center.errors, [])
})

test('after a logout a pending change of the previous user is not sent', async () => {
  const center = await withPreferences()
  center.sync.savePreferences(changing({ hide_details: true }))
  center.sync.savePreferences(changing({ mute_in_dnd: false }))
  center.sync.reset()
  await center.last().resolve(preferences({ hide_details: true }))
  assert.equal(center.calls.length, 1)
  assert.equal(center.state.preferences, null)
})

test('a change is not saved before the preferences are known', async () => {
  const center = setup()
  assert.equal(await center.sync.savePreferences(changing({ hide_details: true })), false)
  assert.equal(center.calls.length, 0)
  assert.equal(center.state.preferences, null)
  assert.deepEqual(center.errors, [])
})

test('a change made during a read keeps what was changed elsewhere', async () => {
  const center = await withPreferences()
  const elsewhere = preferences({ mute_in_dnd: false, types: withoutSummaries() })
  const both = { ...elsewhere, hide_details: true }
  center.sync.loadPreferences()
  const done = center.sync.savePreferences(changing({ hide_details: true }))
  assert.equal(center.state.preferences.hide_details, true)
  assert.equal(center.calls.length, 1)
  await center.last().resolve(elsewhere)
  assert.deepEqual(center.state.preferences, both)
  assert.equal(center.last().name, 'saveNotificationPreferences')
  assert.deepEqual(center.last().args, [both])
  await center.last().resolve(both)
  assert.equal(await done, true)
  assert.deepEqual(center.state.preferences, both)
})

test('a change waiting on a read is sent after that read fails', async () => {
  const timeout = Object.assign(new Error('timeout'), { isAxiosError: true, code: 'ECONNABORTED' })
  for (const [error, expected] of [
    [timeout, 'network_error'],
    [httpError(500), 'error'],
  ]) {
    const center = await withPreferences()
    const saved = preferences({ hide_details: true })
    const read = center.sync.loadPreferences()
    const done = center.sync.savePreferences(changing({ hide_details: true }))
    assert.equal(center.calls.length, 1)
    await center.last().reject(error)
    assert.equal(await read, expected)
    assert.deepEqual(center.last().args, [saved])
    await center.last().resolve(saved)
    assert.equal(await done, true)
    assert.deepEqual(center.state.preferences, saved)
    assert.deepEqual(center.errors, [])
  }
})

test('a change waits also for a read started while it was waiting', async () => {
  const center = await withPreferences()
  center.sync.loadPreferences()
  const first = center.last()
  center.sync.savePreferences(changing({ hide_details: true }))
  center.sync.loadPreferences()
  const second = center.last()
  await first.resolve(preferences())
  center.sync.loadPreferences()
  const third = center.last()
  await second.resolve(preferences())
  assert.equal(center.calls.length, 3)
  await third.resolve(preferences({ mute_in_dnd: false }))
  assert.deepEqual(center.last().args, [preferences({ hide_details: true, mute_in_dnd: false })])
})

test('a change waiting on a read is dropped by a reset', async () => {
  for (const finish of [
    (call) => call.resolve(preferences()),
    (call) => call.reject(httpError(500)),
  ]) {
    const center = await withPreferences()
    center.sync.loadPreferences()
    const read = center.last()
    const done = center.sync.savePreferences(changing({ hide_details: true }))
    center.sync.reset()
    await finish(read)
    assert.equal(await done, false)
    assert.equal(center.calls.length, 1)
    assert.equal(center.state.preferences, null)
    assert.deepEqual(center.errors, [])
  }
})

test('preferences read during a save do not undo it', async () => {
  const center = await withPreferences()
  center.sync.savePreferences(changing({ hide_details: true }))
  const save = center.last()
  center.sync.loadPreferences()
  const late = center.last()
  center.sync.loadPreferences()
  await center.last().resolve(preferences())
  assert.equal(center.state.preferences.hide_details, true)
  await save.resolve(preferences({ hide_details: true }))
  await late.resolve(preferences())
  assert.equal(center.state.preferences.hide_details, true)
})

test('a late read does not replace a newer one', async () => {
  const center = await withPreferences()
  center.sync.loadPreferences()
  const late = center.last()
  center.sync.loadPreferences()
  await center.last().resolve(preferences({ hide_details: true }))
  await late.resolve(preferences())
  assert.equal(center.state.preferences.hide_details, true)
})

const withListAndPreferences = async () => {
  const center = await loaded(page([item(1)]))
  center.sync.loadPreferences()
  await center.last().resolve(preferences())
  center.calls.length = 0
  return center
}

const changedElsewhere = (unreadCount = 1) => event('preferences_updated', unreadCount, null)

test('preferences changed in another client are read again once', async () => {
  const center = await withListAndPreferences()
  center.sync.handleEvent(changedElsewhere(4))
  assert.deepEqual(
    center.calls.map(({ name }) => name),
    ['getNotificationPreferences'],
  )
  assert.equal(center.state.unreadCount, 4)
  assert.deepEqual(center.ids, [1])
  assert.deepEqual(center.read, [])
  await center.last().resolve(preferences({ hide_details: true }))
  assert.equal(center.state.preferences.hide_details, true)
  assert.equal(center.calls.length, 1)
  assert.deepEqual(center.errors, [])
})

test('the event of an own change reads the preferences once and sends nothing', async () => {
  const saved = preferences({ hide_details: true })
  for (const eventFirst of [true, false]) {
    const center = await withListAndPreferences()
    const done = center.sync.savePreferences(changing({ hide_details: true }))
    const save = center.last()
    if (eventFirst) {
      center.sync.handleEvent(changedElsewhere())
      assert.equal(center.calls.length, 1)
    }
    await save.resolve(saved)
    assert.equal(await done, true)
    if (!eventFirst) {
      center.sync.handleEvent(changedElsewhere())
    }
    assert.deepEqual(
      center.calls.map(({ name }) => name),
      ['saveNotificationPreferences', 'getNotificationPreferences'],
    )
    await center.last().resolve(saved)
    assert.equal(center.calls.length, 2)
    assert.deepEqual(center.state.preferences, saved)
  }
})

test('an event during a save keeps the later choice and what was changed elsewhere', async () => {
  const center = await withListAndPreferences()
  const elsewhere = preferences({ hide_details: true, types: withoutSummaries() })
  const all = { ...elsewhere, hide_details: false, mute_in_dnd: false }
  center.sync.savePreferences(changing({ hide_details: true }))
  const save = center.last()
  center.sync.handleEvent(changedElsewhere())
  const done = center.sync.savePreferences(changing({ hide_details: false, mute_in_dnd: false }))
  await save.resolve(preferences({ hide_details: true }))
  assert.equal(center.last().name, 'getNotificationPreferences')
  assert.equal(center.state.preferences.hide_details, false)
  await center.last().resolve(elsewhere)
  assert.equal(center.state.preferences.hide_details, false)
  assert.equal(center.last().name, 'saveNotificationPreferences')
  assert.deepEqual(center.last().args, [all])
  await center.last().resolve(all)
  assert.equal(await done, true)
  assert.deepEqual(center.state.preferences, all)
  assert.equal(center.calls.length, 3)
})

test('an event during a failed save shows what was changed elsewhere', async () => {
  const center = await withListAndPreferences()
  const elsewhere = preferences({ mute_in_dnd: false })
  const done = center.sync.savePreferences(changing({ hide_details: true }))
  const save = center.last()
  center.sync.handleEvent(changedElsewhere())
  await save.reject(httpError(500))
  assert.equal(await done, false)
  await center.last().resolve(elsewhere)
  assert.deepEqual(center.state.preferences, elsewhere)
  assert.deepEqual(center.errors, ['preferences'])
  assert.equal(center.calls.length, 2)
})

test('an event received during a save is forgotten by a reset', async () => {
  const center = await withListAndPreferences()
  center.sync.savePreferences(changing({ hide_details: true }))
  const save = center.last()
  center.sync.handleEvent(changedElsewhere())
  center.sync.reset()
  center.sync.handleEvent(changedElsewhere())
  await save.resolve(preferences({ hide_details: true }))
  assert.equal(center.calls.length, 1)
  center.sync.loadPreferences()
  await center.last().resolve(preferences())
  const done = center.sync.savePreferences(changing({ mute_in_dnd: false }))
  await center.last().resolve(preferences({ mute_in_dnd: false }))
  assert.equal(await done, true)
  assert.equal(center.calls.length, 3)
})

test('a failed read leaves the preferences as they are', async () => {
  const center = await withPreferences()
  const done = center.sync.loadPreferences()
  await center.last().reject(httpError(500))
  assert.equal(await done, 'error')
  assert.deepEqual(center.state.preferences, preferences())
  assert.deepEqual(center.errors, [])
})

test('a failed list tells a network error from the others', async () => {
  const networkError = Object.assign(new Error('Network Error'), { isAxiosError: true })
  for (const [error, expected] of [
    [networkError, true],
    [httpError(500), false],
    [new Error('unexpected'), false],
  ]) {
    const center = setup()
    center.sync.load()
    await center.last().reject(error)
    assert.equal(center.state.status, 'error')
    assert.equal(center.state.isNetworkError, expected)
    center.sync.load()
    await center.last().resolve(page([]))
    assert.equal(center.state.isNetworkError, false)
  }
})
