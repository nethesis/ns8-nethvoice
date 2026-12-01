//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { nextTick, onScopeDispose, watch, type Ref } from 'vue'
import * as v from 'valibot'
import {
  getPreference,
  savePreference,
  type NeDropdownFilterV2Option,
} from '@nethesis/vue-components'
import { PAGE_SIZES } from '@/lib/common'
import { useLoginStore } from '@/stores/login'

export const VIEW_STATE_VERSION = 1
export const TEXT_FILTER_SAVE_DELAY = 300
export const MAX_SAVED_TEXT_FILTER_LENGTH = 200

export type ViewState = Record<string, unknown>

export type ViewStateField = {
  read: () => unknown
  write: (saved: unknown) => void
  debounced?: boolean
  afterRender?: boolean
}

const SavedViewStateSchema = v.object({
  version: v.literal(VIEW_STATE_VERSION),
  state: v.record(v.string(), v.unknown()),
})

export const viewStatePreference = (id: string) => `${id}ViewState`

export const readViewState = (id: string, username: string): ViewState => {
  if (!username) {
    return {}
  }
  try {
    const saved = v.safeParse(
      SavedViewStateSchema,
      getPreference(viewStatePreference(id), username),
    )
    return saved.success ? saved.output.state : {}
  } catch {
    return {}
  }
}

export const writeViewState = (id: string, username: string, state: ViewState) => {
  if (!username) {
    return
  }
  try {
    savePreference(
      viewStatePreference(id),
      Object.keys(state).length > 0 ? { version: VIEW_STATE_VERSION, state } : undefined,
      username,
    )
  } catch {
    return
  }
}

export const valueField = <T, S extends T>(
  target: Ref<T>,
  schema: v.GenericSchema<S>,
): ViewStateField => ({
  read: () => target.value,
  write: (saved) => {
    const parsed = v.safeParse(schema, saved)

    if (parsed.success) {
      target.value = parsed.output
    }
  },
})

export const textField = (target: Ref<string>): ViewStateField => ({
  ...valueField(target, v.pipe(v.string(), v.maxLength(MAX_SAVED_TEXT_FILTER_LENGTH))),
  debounced: true,
})

export const optionsField = (
  target: Ref<NeDropdownFilterV2Option[]>,
  options: () => NeDropdownFilterV2Option[],
): ViewStateField => ({
  read: () => target.value.map((option) => option.id),
  write: (saved) => {
    const parsed = v.safeParse(v.array(v.string()), saved)

    if (!parsed.success) {
      return
    }
    const available = options()
    const selected = parsed.output.flatMap((id) => available.filter((option) => option.id === id))

    if (selected.length > 0 || parsed.output.length === 0) {
      target.value = selected
    }
  },
})

export const paginationFields = (
  pageNum: Ref<number>,
  pageSize: Ref<number>,
  total: () => number,
): Record<'pageSize' | 'pageNum', ViewStateField> => ({
  pageSize: valueField(pageSize, v.picklist(PAGE_SIZES)),
  pageNum: {
    read: () => pageNum.value,
    write: (saved) => {
      const parsed = v.safeParse(v.pipe(v.number(), v.integer(), v.minValue(1)), saved)
      const lastPage = Math.max(1, Math.ceil(total() / pageSize.value))

      if (parsed.success && parsed.output <= lastPage) {
        pageNum.value = parsed.output
      }
    },
    afterRender: true,
  },
})

const sameValue = (first: unknown, second: unknown) =>
  JSON.stringify(first) === JSON.stringify(second)

const isEmptyText = (value: unknown) => typeof value !== 'string' || value === ''

export function useViewState(
  id: string | undefined,
  fields: Record<string, ViewStateField>,
  { ready = () => true }: { ready?: () => boolean } = {},
) {
  const loginStore = useLoginStore()
  const username = loginStore.username

  if (!id || !username) {
    return
  }
  const entries = Object.entries(fields)
  const snapshot = (): ViewState =>
    Object.fromEntries(entries.map(([key, field]) => [key, field.read()]))
  const defaults = snapshot()
  const changes = (): ViewState =>
    Object.fromEntries(
      Object.entries(snapshot()).filter(([key, value]) => !sameValue(value, defaults[key])),
    )
  const saved = readViewState(id, username)
  let restored = false
  let pending: ViewState | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const flush = () => {
    clearTimeout(timer)
    timer = undefined

    if (pending && loginStore.username === username) {
      writeViewState(id, username, pending)
    }
    pending = undefined
  }

  const save = (next: ViewState, previous: ViewState) => {
    const changedKeys = Object.keys({ ...next, ...previous }).filter(
      (key) => !sameValue(next[key], previous[key]),
    )
    pending = next

    if (
      changedKeys.length > 0 &&
      changedKeys.every((key) => fields[key]?.debounced && !isEmptyText(next[key]))
    ) {
      clearTimeout(timer)
      timer = setTimeout(flush, TEXT_FILTER_SAVE_DELAY)
      return
    }
    flush()
  }

  const restore = () => {
    const current = snapshot()

    for (const [key, field] of entries) {
      if (!field.afterRender && key in saved && sameValue(current[key], defaults[key])) {
        field.write(saved[key])
      }
    }
    restored = true
    nextTick(() => {
      for (const [key, field] of entries) {
        if (field.afterRender && key in saved) {
          field.write(saved[key])
        }
      }
    })
  }

  watch(
    () => JSON.stringify(changes()),
    (next, previous) => {
      if (restored) {
        save(JSON.parse(next) as ViewState, JSON.parse(previous) as ViewState)
      }
    },
  )

  if (ready()) {
    restore()
  } else {
    const stop = watch(ready, (isReady) => {
      if (isReady) {
        stop()
        restore()
      }
    })
  }

  onScopeDispose(flush)
}
