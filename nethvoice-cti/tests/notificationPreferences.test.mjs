// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  areQuietHoursValid,
  callSummaryCapability,
  isSummaryEnabled,
  quietHoursErrors,
  quietHoursNotice,
  systemAlertStatus,
  turnOffQuietHours,
  updateType,
  visibleQuietHoursErrors,
  visibleTypes,
  wantsSystemAlerts,
} from '../lib/notificationPreferences.ts'

const type = (enabled, alert = true) => ({ enabled, alert })

const preferences = (over = {}) => ({
  types: {
    missed_call: type(true),
    voicemail: type(true),
    summary_ready: type(true),
    transcription_ready: type(false),
  },
  missed_call_groups: true,
  missed_call_queues: true,
  hide_details: false,
  mute_in_dnd: true,
  quiet_hours: { enabled: false, start: '', end: '' },
  ...over,
})

const quiet = (start, end, enabled = true) => ({ enabled, start, end })

test('summaries and transcriptions are listed only with their permission', () => {
  assert.deepEqual(visibleTypes(false), ['missed_call', 'voicemail'])
  assert.deepEqual(visibleTypes(true), [
    'missed_call',
    'voicemail',
    'summary_ready',
    'transcription_ready',
  ])
})

test('the summary choice comes from the preferences, from the user setting until they are loaded', () => {
  const off = updateType(preferences(), 'summary_ready', { enabled: false })
  assert.equal(isSummaryEnabled(preferences(), false), true)
  assert.equal(isSummaryEnabled(off, true), false)
  assert.equal(isSummaryEnabled(null, false), false)
  for (const setting of [true, '', undefined]) {
    assert.equal(isSummaryEnabled(null, setting), true)
  }
})

test('the summary capability is read only from the answer for the signed-in user', () => {
  const user = { username: 'Mario', call_summary_enabled: true }
  assert.equal(callSummaryCapability(user, 'mario'), true)
  assert.equal(callSummaryCapability({ username: 'mario' }, 'mario'), false)
  assert.equal(callSummaryCapability(user, 'anna'), null)
  assert.equal(callSummaryCapability(user, ''), null)
  assert.equal(callSummaryCapability(undefined, ''), null)
  assert.equal(callSummaryCapability({}, ''), null)
})

test('changing a type leaves everything else as it was', () => {
  const before = preferences({ hide_details: true })
  const after = updateType(before, 'voicemail', { alert: false })
  assert.deepEqual(after.types.voicemail, { enabled: true, alert: false })
  assert.deepEqual(
    { ...after, types: { ...after.types, voicemail: before.types.voicemail } },
    before,
  )
  assert.deepEqual(before.types.voicemail, { enabled: true, alert: true })
})

test('quiet hours need two different times', () => {
  assert.deepEqual(quietHoursErrors(quiet('', '')), { start: 'missing', end: 'missing' })
  assert.deepEqual(quietHoursErrors(quiet('22:00', '')), { end: 'missing' })
  assert.deepEqual(quietHoursErrors(quiet('', '07:00')), { start: 'missing' })
  assert.deepEqual(quietHoursErrors(quiet('22:00', '22:00')), { end: 'same' })
  assert.deepEqual(quietHoursErrors(quiet('22:00', '07:00')), {})
  assert.deepEqual(quietHoursErrors(quiet('09:00', '18:30')), {})
})

test('quiet hours are sent only with a complete range the server accepts', () => {
  assert.equal(areQuietHoursValid(quiet('22:00', '07:00')), true)
  assert.equal(areQuietHoursValid(quiet('00:00', '23:59')), true)
  assert.equal(areQuietHoursValid(quiet('22:00', '')), false)
  assert.equal(areQuietHoursValid(quiet('24:00', '07:00')), false)
  assert.equal(areQuietHoursValid(quiet('7:00', '22:00')), false)
  assert.equal(areQuietHoursValid(quiet('22:00', '22:00')), false)
  assert.equal(areQuietHoursValid(quiet('', '', false)), true)
  assert.equal(areQuietHoursValid(quiet('22:00', '07:00', false)), true)
  assert.equal(areQuietHoursValid(quiet('22:00', '', false)), false)
  assert.equal(areQuietHoursValid(quiet('22:00', '22:00', false)), false)
})

test('quiet hours without both times tell what is in use', () => {
  const off = quiet('', '', false)
  const active = quiet('22:00', '07:00')
  assert.equal(quietHoursNotice(off, off), null)
  assert.equal(quietHoursNotice(off, quiet('', '')), 'incomplete')
  assert.equal(quietHoursNotice(off, quiet('22:00', '')), 'incomplete')
  assert.equal(quietHoursNotice(active, quiet('', '07:00')), 'previous')
  assert.equal(quietHoursNotice(active, quiet('22:00', '')), 'previous')
  assert.equal(quietHoursNotice(off, active), null)
  assert.equal(quietHoursNotice(active, quiet('23:00', '07:00')), null)
})

test('equal quiet hours need only the field error', () => {
  assert.equal(quietHoursNotice(quiet('', '', false), quiet('22:00', '22:00')), null)
  assert.equal(quietHoursNotice(quiet('22:00', '07:00'), quiet('22:00', '22:00')), null)
})

test('quiet hours errors appear after leaving the field', () => {
  const none = { start: false, end: false }
  const start = { start: true, end: false }
  const end = { start: false, end: true }
  assert.deepEqual(visibleQuietHoursErrors(quiet('', ''), none), {})
  assert.deepEqual(visibleQuietHoursErrors(quiet('', ''), start), { start: 'missing' })
  assert.deepEqual(visibleQuietHoursErrors(quiet('', ''), end), { end: 'missing' })
  assert.deepEqual(visibleQuietHoursErrors(quiet('22:00', '22:00'), none), {})
  assert.deepEqual(visibleQuietHoursErrors(quiet('22:00', '22:00'), start), { end: 'same' })
  assert.deepEqual(visibleQuietHoursErrors(quiet('22:00', '22:00'), end), { end: 'same' })
  assert.deepEqual(visibleQuietHoursErrors(quiet('22:00', '07:00'), { start: true, end: true }), {})
})

test('turning quiet hours off keeps the last valid times', () => {
  const active = quiet('22:00', '07:00')
  assert.deepEqual(
    turnOffQuietHours(active, quiet('23:00', '06:00')),
    quiet('23:00', '06:00', false),
  )
  assert.deepEqual(turnOffQuietHours(active, quiet('', '07:00')), quiet('22:00', '07:00', false))
  assert.deepEqual(
    turnOffQuietHours(active, quiet('22:00', '22:00')),
    quiet('22:00', '07:00', false),
  )
})

test('system alerts matter only when a listed type asks for them', () => {
  const none = preferences({
    types: {
      missed_call: type(true, false),
      voicemail: type(false),
      summary_ready: type(true),
      transcription_ready: type(false),
    },
  })
  assert.equal(wantsSystemAlerts(preferences(), visibleTypes(false)), true)
  assert.equal(wantsSystemAlerts(none, visibleTypes(false)), false)
  assert.equal(wantsSystemAlerts(none, visibleTypes(true)), true)
})

test('system alerts are not promised where the browser cannot show them', () => {
  const Notification = (permission) => ({ permission })
  assert.equal(systemAlertStatus({ isSecureContext: true }), 'unavailable')
  assert.equal(
    systemAlertStatus({ isSecureContext: false, Notification: Notification('denied') }),
    'unavailable',
  )
  for (const permission of ['default', 'denied', 'granted']) {
    assert.equal(
      systemAlertStatus({ isSecureContext: true, Notification: Notification(permission) }),
      permission,
    )
  }
})
