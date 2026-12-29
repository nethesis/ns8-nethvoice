// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isModalOpen, registerModal, subscribeToModals } from '../lib/openModals.ts'

test('a modal is open until every open one is closed', () => {
  const seen = []
  const unsubscribe = subscribeToModals(() => seen.push(isModalOpen()))
  assert.equal(isModalOpen(), false)
  const closeFirst = registerModal()
  const closeSecond = registerModal()
  closeFirst()
  closeFirst()
  assert.equal(isModalOpen(), true)
  closeSecond()
  assert.equal(isModalOpen(), false)
  assert.deepEqual([seen[0], seen[seen.length - 1]], [true, false])
  unsubscribe()
  registerModal()()
  assert.equal(seen[seen.length - 1], false)
  assert.equal(seen.length, 4)
})
