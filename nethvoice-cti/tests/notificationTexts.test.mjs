// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

const root = new URL('../', import.meta.url)

const sources = ['components/', 'hooks/', 'lib/'].flatMap((folder) =>
  readdirSync(new URL(folder, root), { recursive: true })
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => readFileSync(new URL(folder + name, root), 'utf8')),
)

const usedKeys = [
  ...new Set(
    sources.flatMap((source) =>
      [...source.matchAll(/(['"`])Notifications\.([^'"`]+)\1/g)].map((match) => match[2]),
    ),
  ),
]

const texts = (language) =>
  JSON.parse(readFileSync(new URL(`public/locales/${language}/translation.json`, root), 'utf8'))
    .Notifications

const parameters = (text) => [...text.matchAll(/{{(\w+)}}/g)].map((match) => match[1]).sort()

test('every notification text exists in English and Italian', () => {
  assert.ok(usedKeys.length > 20)
  for (const language of ['en', 'it']) {
    const available = texts(language)
    const missing = usedKeys.filter((key) => !available[key] && !available[`${key}_other`])
    assert.deepEqual(missing, [], language)
  }
})

test('the two languages have the same notification keys, all used', () => {
  const english = texts('en')
  const italian = texts('it')
  assert.deepEqual(Object.keys(italian).sort(), Object.keys(english).sort())
  for (const [key, text] of Object.entries(english)) {
    assert.deepEqual(parameters(italian[key]), parameters(text), key)
    assert.ok(usedKeys.includes(key.replace(/_(one|other)$/, '')), `unused: ${key}`)
  }
})
