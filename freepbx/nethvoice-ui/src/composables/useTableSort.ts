//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { ref, shallowRef } from 'vue'
import * as v from 'valibot'
import type { SortEvent } from '@nethesis/vue-components'
import { valueField } from '@/composables/useViewState'
import { compareNatural } from '@/lib/common'

export type RowComparators<T, K extends string> = Record<K, (a: T, b: T) => number>

export const byText =
  <T>(read: (row: T) => string | null | undefined) =>
  (a: T, b: T) =>
    compareNatural(read(a) ?? '', read(b) ?? '')

export const byNumber =
  <T>(read: (row: T) => number | null | undefined) =>
  (a: T, b: T) =>
    (read(a) ?? 0) - (read(b) ?? 0)

export const sortRows = <T, K extends string>(
  rows: readonly T[],
  key: K | undefined,
  descending: boolean,
  comparators: RowComparators<T, K>,
  fallback: K,
): T[] => {
  if (key === undefined) {
    return [...rows]
  }
  const direction = descending ? -1 : 1

  return [...rows].sort(
    (a, b) => (comparators[key](a, b) || comparators[fallback](a, b)) * direction,
  )
}

export function useTableSort<K extends string>(
  keys: readonly [K, ...K[]],
  defaultKey: K | undefined,
  defaultDescending = false,
) {
  const sortKey = shallowRef<K | undefined>(defaultKey)
  const sortDescending = ref(defaultDescending)

  const toKey = (key: string | undefined): K | undefined =>
    keys.find((item) => item === key) ?? defaultKey

  function setSortKey(key: string | undefined) {
    sortKey.value = toKey(key)
  }

  function setSortDescending(descending: boolean | undefined) {
    sortDescending.value = descending ?? false
  }

  function onSort(event: SortEvent) {
    sortKey.value = toKey(event.key)
    sortDescending.value = event.descending
  }

  function resetSort() {
    sortKey.value = defaultKey
    sortDescending.value = defaultDescending
  }

  const sortFields = {
    sortKey: valueField(sortKey, v.optional(v.picklist(keys))),
    sortDescending: valueField(sortDescending, v.boolean()),
  }

  return { sortKey, sortDescending, setSortKey, setSortDescending, onSort, resetSort, sortFields }
}
