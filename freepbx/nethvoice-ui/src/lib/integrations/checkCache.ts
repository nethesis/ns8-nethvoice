//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'

export const CHECK_CACHE_STORAGE_KEY = 'nethvoiceIntegrationChecks'

const StoredChecksSchema = v.object({
  user: v.string(),
  entries: v.record(
    v.string(),
    v.object({ signature: v.string(), value: v.unknown(), at: v.number() }),
  ),
})

type StoredChecks = v.InferOutput<typeof StoredChecksSchema>

const load = (user: string): StoredChecks => {
  try {
    const stored = v.safeParse(
      StoredChecksSchema,
      JSON.parse(sessionStorage.getItem(CHECK_CACHE_STORAGE_KEY) ?? 'null'),
    )
    return stored.success && stored.output.user === user ? stored.output : { user, entries: {} }
  } catch {
    return { user, entries: {} }
  }
}

const save = (stored: StoredChecks) => {
  try {
    sessionStorage.setItem(CHECK_CACHE_STORAGE_KEY, JSON.stringify(stored))
  } catch {
    return
  }
}

export const readCachedCheck = (
  user: string,
  key: string,
  signature: string,
  maxAge: number,
  now = Date.now(),
): unknown => {
  if (!user) {
    return undefined
  }
  const entry = load(user).entries[key]

  return entry && entry.signature === signature && now >= entry.at && now - entry.at < maxAge
    ? entry.value
    : undefined
}

export const writeCachedCheck = (
  user: string,
  key: string,
  signature: string,
  value: unknown,
  now = Date.now(),
) => {
  if (!user) {
    return
  }
  const stored = load(user)

  stored.entries[key] = { signature, value, at: now }
  save(stored)
}

export const forgetCachedCheck = (user: string, key: string) => {
  const stored = load(user)

  if (key in stored.entries) {
    delete stored.entries[key]
    save(stored)
  }
}

export const clearCachedChecks = () => {
  try {
    sessionStorage.removeItem(CHECK_CACHE_STORAGE_KEY)
  } catch {
    return
  }
}
