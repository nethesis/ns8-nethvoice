// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getImageOverlay, getStreamOverlay, hasStreamFrame } from '../lib/videoSourceOverlay.ts'

const state = (status, hasPicture = false) => ({ status, hasPicture })

test('a stream that is connecting shows the loading skeleton without a message', () => {
  assert.deepEqual(getStreamOverlay(state('connecting'), true), {
    kind: 'loading',
    message: null,
  })
  assert.equal(hasStreamFrame(state('connecting')), false)
})

test('the loading skeleton disappears on the first frame', () => {
  assert.deepEqual(getStreamOverlay(state('playing', true), true), { kind: 'none' })
  assert.equal(hasStreamFrame(state('playing', true)), true)
})

test('a stream waiting for its first picture keeps the skeleton with the waiting message', () => {
  assert.deepEqual(getStreamOverlay(state('waiting', false), true), {
    kind: 'loading',
    message: 'waiting',
  })
  assert.equal(hasStreamFrame(state('waiting', false)), false)
})

test('a stalled stream keeps its last picture with a spinner over it', () => {
  assert.deepEqual(getStreamOverlay(state('waiting', true), true), {
    kind: 'buffering',
    message: 'waiting',
  })
  assert.deepEqual(getStreamOverlay(state('reconnecting', true), true), {
    kind: 'buffering',
    message: 'reconnecting',
  })
  assert.equal(hasStreamFrame(state('waiting', true)), true)
  assert.equal(hasStreamFrame(state('reconnecting', true)), true)
})

test('reconnecting without a picture shows the skeleton', () => {
  assert.deepEqual(getStreamOverlay(state('reconnecting', false), true), {
    kind: 'loading',
    message: 'reconnecting',
  })
})

test('the error state is never covered by the loading skeleton', () => {
  assert.deepEqual(getStreamOverlay(state('unavailable', false), true), { kind: 'unavailable' })
  assert.deepEqual(getStreamOverlay(state('unavailable', true), true), { kind: 'unavailable' })
})

test('a closed stream shows the paused state and no loading', () => {
  for (const status of ['connecting', 'waiting', 'reconnecting', 'playing', 'unavailable']) {
    assert.deepEqual(getStreamOverlay(state(status, true), false), { kind: 'paused' })
  }
})

test('an image source shows the skeleton until its first image loads', () => {
  assert.deepEqual(getImageOverlay({ url: '', hasFailedImage: false, loaded: false }), {
    kind: 'loading',
    message: null,
  })
  assert.deepEqual(
    getImageOverlay({ url: 'data:image/jpeg;base64,AAAA', hasFailedImage: false, loaded: false }),
    { kind: 'loading', message: null },
  )
  assert.deepEqual(
    getImageOverlay({ url: 'data:image/jpeg;base64,AAAA', hasFailedImage: false, loaded: true }),
    { kind: 'none' },
  )
})

test('an image that fails shows the error state, not the skeleton', () => {
  assert.deepEqual(
    getImageOverlay({ url: 'data:image/jpeg;base64,AAAA', hasFailedImage: true, loaded: false }),
    { kind: 'unavailable' },
  )
})
