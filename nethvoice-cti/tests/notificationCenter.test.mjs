// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  alertKind,
  applyNotificationEvent,
  availableActions,
  callerName,
  callerNumber,
  counterText,
  DEFAULT_NOTIFICATION_PREFERENCES,
  eventAlertKind,
  groupByDay,
  hidesDetails,
  isQuietTime,
  rowActions,
  notificationButton,
} from '../lib/notificationCenter.ts'

process.env.TZ = 'Europe/Rome'

const item = (id, over = {}) => ({
  id,
  type: 'missed_call',
  data: { number: '0000000001', name: '' },
  created_at: '2026-12-24T10:00:00Z',
  read: false,
  ...over,
})

const event = (action, notification) => ({ action, notification, unread_count: 0, alert: false })

const ids = (items) => items.map((i) => i.id)

const frozen = (items) => Object.freeze(items.map((i) => Object.freeze(i)))

test('a created notification goes on top, only once', () => {
  const items = frozen([item(2), item(1)])
  assert.deepEqual(ids(applyNotificationEvent(items, event('created', item(3)), 'all')), [3, 2, 1])
  const again = applyNotificationEvent(items, event('created', item(1, { read: true })), 'all')
  assert.deepEqual(ids(again), [2, 1])
  assert.equal(again[1].read, true)
  assert.deepEqual(ids(items), [2, 1])
})

test('a created notification of another category is ignored', () => {
  const cases = {
    calls: ['missed_call'],
    voicemail: ['voicemail'],
    ai: ['summary_ready', 'transcription_ready'],
  }
  const types = Object.values(cases).flat()
  for (const [category, accepted] of Object.entries(cases)) {
    for (const type of types) {
      const result = applyNotificationEvent([], event('created', item(1, { type })), category)
      assert.equal(result.length, accepted.includes(type) ? 1 : 0, `${category} ${type}`)
    }
  }
})

test('an unknown type belongs only to the list of all notifications', () => {
  const created = event('created', item(1, { type: 'chat_message' }))
  assert.deepEqual(ids(applyNotificationEvent([], created, 'all')), [1])
  for (const category of ['calls', 'voicemail', 'ai']) {
    assert.deepEqual(applyNotificationEvent([], created, category), [])
  }
})

test('an updated notification replaces the one in the list', () => {
  const items = frozen([item(2), item(1)])
  const result = applyNotificationEvent(items, event('updated', item(1, { read: true })), 'all')
  assert.deepEqual(
    result.map((i) => [i.id, i.read]),
    [
      [2, false],
      [1, true],
    ],
  )
  assert.equal(items[1].read, false)
  assert.deepEqual(ids(applyNotificationEvent(items, event('updated', item(9)), 'all')), [2, 1])
})

test('a removed notification leaves the list', () => {
  const items = frozen([item(2), item(1)])
  assert.deepEqual(ids(applyNotificationEvent(items, event('removed', item(2)), 'all')), [1])
  assert.deepEqual(ids(items), [2, 1])
})

test('read all marks every notification and cleared empties the list', () => {
  const items = frozen([item(2), item(1)])
  const read = applyNotificationEvent(items, event('read_all'), 'all')
  assert.deepEqual(
    read.map((i) => i.read),
    [true, true],
  )
  assert.equal(items[0].read, false)
  assert.deepEqual(applyNotificationEvent(items, event('cleared'), 'all'), [])
  assert.equal(items.length, 2)
})

test('notifications are grouped as today, yesterday and by date', () => {
  const items = [
    item(3, { created_at: '2026-12-24T08:00:00Z' }),
    item(2, { created_at: '2026-12-23T08:00:00Z' }),
    item(1, { created_at: '2026-12-20T08:00:00Z' }),
  ]
  const groups = groupByDay(items, new Date('2026-12-24T12:00:00Z'))
  assert.deepEqual(
    groups.map((g) => [g.day, ids(g.items)]),
    [
      ['today', [3]],
      ['yesterday', [2]],
      ['2026-12-20', [1]],
    ],
  )
  assert.deepEqual(groupByDay([], new Date()), [])
})

test('the day changes at local midnight', () => {
  const items = [
    item(2, { created_at: '2026-12-23T23:01:00Z' }),
    item(1, { created_at: '2026-12-23T22:59:00Z' }),
  ]
  const groups = groupByDay(items, new Date('2026-12-23T23:30:00Z'))
  assert.deepEqual(
    groups.map((g) => [g.day, ids(g.items)]),
    [
      ['today', [2]],
      ['yesterday', [1]],
    ],
  )
})

test('yesterday is found across a year and a daylight saving change', () => {
  const newYear = groupByDay(
    [item(1, { created_at: '2026-12-31T12:00:00Z' })],
    new Date('2027-01-01T12:00:00Z'),
  )
  assert.equal(newYear[0].day, 'yesterday')
  const dst = groupByDay(
    [item(1, { created_at: '2026-03-28T22:30:00Z' })],
    new Date('2026-03-29T22:30:00Z'),
  )
  assert.equal(dst[0].day, '2026-03-28')
})

const at = (time) => new Date(`2026-12-24T${time}:00`)
const quiet = (start, end, enabled = true) => ({ enabled, start, end })

test('quiet hours can cross midnight', () => {
  const night = quiet('20:00', '08:00')
  assert.equal(isQuietTime(night, at('20:00')), true)
  assert.equal(isQuietTime(night, at('21:00')), true)
  assert.equal(isQuietTime(night, at('00:00')), true)
  assert.equal(isQuietTime(night, at('07:59')), true)
  assert.equal(isQuietTime(night, at('08:00')), false)
  assert.equal(isQuietTime(night, at('12:00')), false)
  assert.equal(isQuietTime(night, at('19:59')), false)
})

test('quiet hours within the same day', () => {
  const lunch = quiet('12:00', '14:00')
  assert.equal(isQuietTime(lunch, at('12:00')), true)
  assert.equal(isQuietTime(lunch, at('13:59')), true)
  assert.equal(isQuietTime(lunch, at('14:00')), false)
  assert.equal(isQuietTime(lunch, at('11:59')), false)
})

test('quiet hours that are disabled, empty or invalid are never quiet', () => {
  assert.equal(isQuietTime(quiet('20:00', '08:00', false), at('21:00')), false)
  assert.equal(isQuietTime(quiet('20:00', '20:00'), at('20:00')), false)
  assert.equal(isQuietTime(quiet('', ''), at('21:00')), false)
  assert.equal(isQuietTime(quiet('20:00', ''), at('21:00')), false)
  assert.equal(isQuietTime(quiet('', '08:00'), at('07:00')), false)
  assert.equal(isQuietTime(quiet('25:00', '08:00'), at('07:00')), false)
  assert.equal(isQuietTime(quiet('20:00', 'eight'), at('21:00')), false)
})

const alertInput = (over = {}, preferences = {}) => ({
  alert: true,
  pageFocused: false,
  dnd: false,
  now: at('12:00'),
  preferences: { mute_in_dnd: true, quiet_hours: quiet('', '', false), ...preferences },
  ...over,
})

test('the alert is a toast on the focused page and a system one otherwise', () => {
  assert.equal(alertKind(alertInput({ pageFocused: true })), 'toast')
  assert.equal(alertKind(alertInput()), 'system')
})

test('nothing is shown when the server does not ask for an alert', () => {
  assert.equal(alertKind(alertInput({ alert: false })), 'none')
  assert.equal(alertKind(alertInput({ alert: false, pageFocused: true })), 'none')
})

test('do not disturb mutes only when the user asked for it', () => {
  assert.equal(alertKind(alertInput({ dnd: true })), 'none')
  assert.equal(alertKind(alertInput({ dnd: true, pageFocused: true })), 'none')
  assert.equal(alertKind(alertInput({ dnd: true }, { mute_in_dnd: false })), 'system')
})

test('quiet hours mute every alert', () => {
  const preferences = { quiet_hours: quiet('20:00', '08:00') }
  assert.equal(alertKind(alertInput({ now: at('21:00') }, preferences)), 'none')
  assert.equal(alertKind(alertInput({ now: at('21:00'), pageFocused: true }, preferences)), 'none')
  assert.equal(alertKind(alertInput({ now: at('12:00') }, preferences)), 'system')
})

test('a missed call can be called back and added to the phonebook', () => {
  assert.deepEqual(availableActions(item(1)), ['call_back', 'add_contact'])
  const sameAsNumber = item(1, { data: { number: '0000000001', name: '0000000001' } })
  assert.deepEqual(availableActions(sameAsNumber), ['call_back', 'add_contact'])
  const known = item(1, { data: { number: '0000000001', name: 'Mario Rossi' } })
  assert.deepEqual(availableActions(known), ['call_back'])
})

test('the actions of the other types', () => {
  assert.deepEqual(availableActions(item(1, { type: 'voicemail' })), ['listen', 'call_back'])
  assert.deepEqual(availableActions(item(1, { type: 'summary_ready' })), [
    'show_summary',
    'copy_summary',
  ])
  assert.deepEqual(availableActions(item(1, { type: 'transcription_ready' })), [
    'show_transcription',
  ])
  assert.deepEqual(availableActions(item(1, { type: 'chat_message' })), [])
})

test('an anonymous number cannot be called back or added', () => {
  const data = { number: '', name: '' }
  assert.deepEqual(availableActions(item(1, { data })), [])
  assert.deepEqual(availableActions(item(1, { data: { number: '', name: 'Anonymous' } })), [])
  assert.deepEqual(availableActions(item(1, { type: 'voicemail', data })), ['listen'])
})

test('placeholders of hidden callers are not numbers', () => {
  const placeholders = [
    '',
    '  ',
    'anonymous',
    'Anonymous',
    '<unknown>',
    'UNAVAILABLE',
    ' <restricted> ',
  ]
  for (const number of placeholders) {
    const data = { number, name: '' }
    assert.equal(callerNumber(data), '', number)
    assert.deepEqual(availableActions(item(1, { data })), [], number)
    assert.deepEqual(availableActions(item(1, { type: 'voicemail', data })), ['listen'], number)
  }
})

test('a real number is only trimmed', () => {
  assert.equal(callerNumber({ number: '+39 000 000001', name: '' }), '+39 000 000001')
  assert.equal(callerNumber({ number: ' 0000000001 ', name: '' }), '0000000001')
  const padded = item(1, { data: { number: ' 0000000001 ', name: '0000000001' } })
  assert.deepEqual(availableActions(padded), ['call_back', 'add_contact'])
})

const createdAt = (id, time) => item(id, { created_at: `2026-12-24T${time}:00Z` })

const create = (items, notification) =>
  ids(applyNotificationEvent(frozen(items), event('created', notification), 'all'))

test('an older notification created later goes to its place', () => {
  const items = [createdAt(5, '12:00'), createdAt(4, '10:00')]
  assert.deepEqual(create(items, createdAt(6, '11:00')), [5, 6, 4])
  assert.deepEqual(create(items, createdAt(6, '09:00')), [5, 4, 6])
  assert.deepEqual(create(items, createdAt(6, '13:00')), [6, 5, 4])
  assert.deepEqual(create(items, createdAt(4, '13:00')), [4, 5])
})

test('the id orders notifications with equal or invalid dates', () => {
  const items = [createdAt(5, '10:00'), createdAt(3, '10:00')]
  assert.deepEqual(create(items, createdAt(4, '10:00')), [5, 4, 3])
  assert.deepEqual(create(items, item(4, { created_at: '' })), [5, 4, 3])
  assert.deepEqual(create([item(5, { created_at: 'x' })], createdAt(6, '09:00')), [6, 5])
})

test('items of the same day keep their order and malformed dates are skipped', () => {
  const items = [
    createdAt(1, '08:00'),
    item(2, { created_at: 'yesterday' }),
    createdAt(3, '09:00'),
    item(4, { created_at: '' }),
  ]
  const groups = groupByDay(items, new Date('2026-12-24T12:00:00Z'))
  assert.deepEqual(
    groups.map((g) => [g.day, ids(g.items)]),
    [['today', [1, 3]]],
  )
})

test('the caller name is empty when it only repeats a number or hides the caller', () => {
  const name = (over) => callerName({ number: '0000000001', name: '', ...over })
  assert.equal(name({ name: ' Mario Rossi ' }), 'Mario Rossi')
  assert.equal(name({ name: '0000000001' }), '')
  assert.equal(name({ number: 'anonymous', name: 'Anonymous' }), '')
  assert.equal(name({ number: '', name: 'Mario Rossi' }), 'Mario Rossi')
  assert.equal(name({ name: undefined }), '')
})

test('a notification without the expected data does not throw', () => {
  for (const data of [undefined, null, {}]) {
    assert.equal(callerNumber(data), '')
    assert.equal(callerName(data), '')
    assert.deepEqual(availableActions(item(1, { type: 'chat_message', data })), [])
    assert.deepEqual(availableActions(item(1, { data })), [])
  }
})

test('the counter stops at 99', () => {
  assert.deepEqual([0, 1, 99, 100, 2500].map(counterText), ['', '1', '99', '99+', '99+'])
})

const eventInput = (over = {}) => ({
  event: { ...event('created', item(1)), alert: true },
  alertedIds: new Set(),
  isListVisible: false,
  pageFocused: true,
  dnd: false,
  preferences: null,
  now: new Date(2026, 11, 24, 12, 0),
  ...over,
})

test('only a created notification alerts', () => {
  assert.equal(eventAlertKind(eventInput()), 'toast')
  assert.equal(eventAlertKind(eventInput({ pageFocused: false })), 'system')
  for (const action of ['updated', 'removed', 'read_all', 'cleared', 'preferences_updated']) {
    const other = { ...event(action, item(1)), alert: true }
    assert.equal(eventAlertKind(eventInput({ event: other })), 'none', action)
  }
  const empty = { ...event('created'), alert: true }
  assert.equal(eventAlertKind(eventInput({ event: empty })), 'none')
})

test('the same notification never alerts twice', () => {
  assert.equal(eventAlertKind(eventInput({ alertedIds: new Set([1]) })), 'none')
  assert.equal(eventAlertKind(eventInput({ alertedIds: new Set([2]) })), 'toast')
})

test('a notification already read on another client does not alert', () => {
  const read = { ...event('created', item(1, { read: true })), alert: true }
  assert.equal(eventAlertKind(eventInput({ event: read })), 'none')
})

test('the list on the screen takes the place of the toast, not of the system alert', () => {
  assert.equal(eventAlertKind(eventInput({ isListVisible: true })), 'listed')
  assert.equal(eventAlertKind(eventInput({ isListVisible: true, pageFocused: false })), 'system')
})

test('the default preferences apply until the saved ones arrive', () => {
  assert.equal(eventAlertKind(eventInput({ dnd: true })), 'none')
  const preferences = { ...DEFAULT_NOTIFICATION_PREFERENCES, mute_in_dnd: false }
  assert.equal(eventAlertKind(eventInput({ dnd: true, preferences })), 'toast')
  assert.equal(DEFAULT_NOTIFICATION_PREFERENCES.types.transcription_ready.enabled, false)
  assert.equal(DEFAULT_NOTIFICATION_PREFERENCES.hide_details, false)
  assert.equal(DEFAULT_NOTIFICATION_PREFERENCES.quiet_hours.enabled, false)
})

test('the details stay hidden until the preferences arrive', () => {
  assert.equal(hidesDetails(null), true)
  assert.equal(hidesDetails(DEFAULT_NOTIFICATION_PREFERENCES), false)
  assert.equal(hidesDetails({ ...DEFAULT_NOTIFICATION_PREFERENCES, hide_details: true }), true)
})

test('a row offers to copy only when the browser can', () => {
  const summary = item(1, { type: 'summary_ready' })
  assert.deepEqual(rowActions(summary, true), ['show_summary', 'copy_summary'])
  assert.deepEqual(rowActions(summary, false), ['show_summary'])
  assert.deepEqual(rowActions(item(1, { type: 'chat_message' }), true), [])
})

test('the toast does not offer to call back during a call', () => {
  const button = (over, isBusy) =>
    notificationButton(item(1, over), { canCallBack: !isBusy, isModalOpen: false })
  assert.equal(button({}, false), 'call_back')
  assert.equal(button({}, true), 'show_notifications')
  assert.equal(button({ type: 'voicemail' }, true), 'listen')
  assert.equal(button({ type: 'chat_message' }, false), 'show_notifications')
})

test('the toast does not offer to open a drawer under an open modal', () => {
  const button = (over, isBusy = false) =>
    notificationButton(item(1, over), { canCallBack: !isBusy, isModalOpen: true })
  assert.equal(button({ type: 'summary_ready' }), undefined)
  assert.equal(button({ type: 'transcription_ready' }), undefined)
  assert.equal(button({ type: 'chat_message' }), undefined)
  assert.equal(button({}, true), undefined)
  assert.equal(button({}), 'call_back')
  assert.equal(button({ type: 'voicemail' }), 'listen')
})
