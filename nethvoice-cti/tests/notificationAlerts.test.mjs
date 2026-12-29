// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { claimAlert, createAlertQueue } from '../lib/notificationAlerts.ts'

const DELAY = 500

const settle = () => new Promise((resolve) => setImmediate(resolve))

const browser = () => {
  const claimed = new Set()
  return async (id) => !claimed.has(id) && Boolean(claimed.add(id))
}

const withTimers = (t) => t.mock.timers.enable({ apis: ['setTimeout'] })

test('two background tabs show one alert', async (t) => {
  withTimers(t)
  const claim = browser()
  const shown = []
  for (const tab of ['first', 'second']) {
    createAlertQueue({ claim, delay: DELAY }).add(1, () => shown.push(tab), { wait: true })
  }
  t.mock.timers.tick(DELAY)
  await settle()
  assert.deepEqual(shown, ['first'])
})

test('the tab in use wins over the background ones', async (t) => {
  withTimers(t)
  const claim = browser()
  const shown = []
  createAlertQueue({ claim, delay: DELAY }).add(1, () => shown.push('background'), { wait: true })
  createAlertQueue({ claim, delay: DELAY }).add(1, () => shown.push('in use'))
  await settle()
  t.mock.timers.tick(DELAY)
  await settle()
  assert.deepEqual(shown, ['in use'])
})

test('a cancelled queue shows nothing, waiting or already claiming', async (t) => {
  withTimers(t)
  const shown = []
  let answer
  const claim = () => new Promise((resolve) => (answer = resolve))
  const queue = createAlertQueue({ claim, delay: DELAY })
  queue.add(1, () => shown.push(1), { wait: true })
  queue.add(2, () => shown.push(2))
  queue.cancelAll()
  answer(true)
  t.mock.timers.tick(DELAY)
  await settle()
  assert.deepEqual(shown, [])
})

test('a removed notification does not alert, waiting or already claiming', async (t) => {
  withTimers(t)
  const shown = []
  const answers = []
  const claim = () => new Promise((resolve) => answers.push(resolve))
  const queue = createAlertQueue({ claim, delay: DELAY })
  queue.add(1, () => shown.push(1), { wait: true })
  queue.add(2, () => shown.push(2))
  queue.add(3, () => shown.push(3))
  queue.cancel(1)
  queue.cancel(2)
  answers.forEach((answer) => answer(true))
  t.mock.timers.tick(DELAY)
  await settle()
  assert.equal(answers.length, 2)
  assert.deepEqual(shown, [3])
  assert.equal(queue.ids.has(1), true)
})

test('a notification is known as soon as it is added', () => {
  const queue = createAlertQueue({ claim: browser(), delay: DELAY })
  assert.equal(queue.ids.has(1), false)
  queue.add(1, () => {}, { wait: true })
  assert.equal(queue.ids.has(1), true)
  queue.cancelAll()
})

test('a claim is granted once, and always without the browser support', async (t) => {
  const held = new Set()
  const locks = {
    request: async (name, options, callback) => {
      assert.deepEqual(options, { ifAvailable: true })
      if (held.has(name)) {
        return callback(null)
      }
      held.add(name)
      await callback({ name })
      held.delete(name)
    },
  }
  withTimers(t)
  assert.equal(await claimAlert(1, locks), true)
  assert.equal(await claimAlert(1, locks), false)
  assert.equal(await claimAlert(2, locks), true)
  assert.equal(await claimAlert(1, undefined), true)
  const broken = { request: () => Promise.reject(new Error('denied')) }
  assert.equal(await claimAlert(1, broken), true)
})
