//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, effectScope, nextTick, ref, watch } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import * as v from 'valibot'
import type { NeDropdownFilterV2Option } from '@nethesis/vue-components'
import { CREDENTIALS_STORAGE_KEY } from '@/lib/config'
import { useLoginStore } from '@/stores/login'
import {
  optionsField,
  paginationFields,
  readViewState,
  TEXT_FILTER_SAVE_DELAY,
  textField,
  useViewState,
  valueField,
  VIEW_STATE_VERSION,
} from './useViewState'

const SORT_KEYS = ['name', 'extension'] as const

const GROUPS: NeDropdownFilterV2Option[] = [
  { id: '1', label: 'Sales' },
  { id: '2', label: 'Support' },
]

const signIn = (user: string) =>
  localStorage.setItem(CREDENTIALS_STORAGE_KEY, JSON.stringify({ user, hash: 'secret' }))

const preferencesOf = (user: string) =>
  JSON.parse(localStorage.getItem(`preferences-${user}`) ?? '{}') as Record<string, unknown>

const saveState = (user: string, state: Record<string, unknown>, version = VIEW_STATE_VERSION) =>
  localStorage.setItem(
    `preferences-${user}`,
    JSON.stringify({ ...preferencesOf(user), tableViewState: { version, state } }),
  )

const mountTable = (options: { ready?: boolean; total?: number; resetsPage?: boolean } = {}) => {
  const pinia = createPinia()
  createApp({}).use(pinia).use(PiniaColada)
  setActivePinia(pinia)

  const text = ref('')
  const groups = ref<NeDropdownFilterV2Option[]>([])
  const status = ref<NeDropdownFilterV2Option[]>([{ id: 'any', label: 'Any' }])
  const sortKey = ref<string>('name')
  const sortDescending = ref(false)
  const pageNum = ref(1)
  const pageSize = ref(10)
  const total = ref(options.total ?? 100)
  const ready = ref(options.ready ?? true)
  const groupOptions = ref<NeDropdownFilterV2Option[]>(ready.value ? GROUPS : [])
  const scope = effectScope()

  scope.run(() => {
    useViewState(
      'table',
      {
        text: textField(text),
        groups: optionsField(groups, () => groupOptions.value),
        status: optionsField(status, () => [
          { id: 'any', label: 'Any' },
          { id: 'enabled', label: 'Enabled' },
        ]),
        sortKey: valueField(sortKey, v.picklist(SORT_KEYS)),
        sortDescending: valueField(sortDescending, v.boolean()),
        ...paginationFields(pageNum, pageSize, () => total.value),
      },
      { ready: () => ready.value },
    )

    if (options.resetsPage) {
      watch([text, sortKey, pageSize], () => {
        pageNum.value = 1
      })
    }
  })
  return {
    text,
    groups,
    status,
    sortKey,
    sortDescending,
    pageNum,
    pageSize,
    total,
    ready,
    groupOptions,
    scope,
  }
}

describe('useViewState', () => {
  beforeEach(() => {
    localStorage.clear()
    signIn('admin')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('should restore the saved filters, sort and page of the signed-in user', async () => {
    saveState('admin', {
      text: 'anna',
      groups: ['2'],
      status: ['enabled'],
      sortKey: 'extension',
      sortDescending: true,
      pageSize: 25,
      pageNum: 3,
    })

    const table = mountTable()
    await nextTick()

    expect(table.text.value).toBe('anna')
    expect(table.groups.value).toEqual([GROUPS[1]])
    expect(table.status.value).toEqual([{ id: 'enabled', label: 'Enabled' }])
    expect(table.sortKey.value).toBe('extension')
    expect(table.sortDescending.value).toBe(true)
    expect(table.pageSize.value).toBe(25)
    expect(table.pageNum.value).toBe(3)
  })

  it('should restore the page after the watchers that go back to the first page', async () => {
    saveState('admin', { text: 'anna', sortKey: 'extension', pageSize: 25, pageNum: 2 })

    const table = mountTable({ resetsPage: true })
    table.text.value = 'anna '
    await nextTick()
    await nextTick()

    expect(table.pageNum.value).toBe(2)
  })

  it('should ignore invalid or stale values and keep the defaults', async () => {
    saveState('admin', {
      text: 42,
      groups: ['9'],
      status: ['removed'],
      sortKey: 'removed',
      sortDescending: 'yes',
      pageSize: 7,
      pageNum: 11,
    })

    const table = mountTable()
    await nextTick()

    expect(table.text.value).toBe('')
    expect(table.groups.value).toEqual([])
    expect(table.status.value).toEqual([{ id: 'any', label: 'Any' }])
    expect(table.sortKey.value).toBe('name')
    expect(table.sortDescending.value).toBe(false)
    expect(table.pageSize.value).toBe(10)
    expect(table.pageNum.value).toBe(1)
  })

  it('should keep the valid options of a filter and drop the removed ones', async () => {
    saveState('admin', { groups: ['1', '9'] })

    const table = mountTable()
    await nextTick()

    expect(table.groups.value).toEqual([GROUPS[0]])
  })

  it('should ignore the state saved by another version', async () => {
    saveState('admin', { sortKey: 'extension' }, VIEW_STATE_VERSION + 1)

    const table = mountTable()
    await nextTick()

    expect(table.sortKey.value).toBe('name')
  })

  it('should wait for the data before restoring the filters and the page', async () => {
    saveState('admin', { groups: ['1'], pageNum: 4 })

    const table = mountTable({ ready: false })
    await nextTick()
    expect(table.groups.value).toEqual([])

    table.groupOptions.value = GROUPS
    table.ready.value = true
    await nextTick()
    await nextTick()

    expect(table.groups.value).toEqual([GROUPS[0]])
    expect(table.pageNum.value).toBe(4)
  })

  it('should not override a filter changed before the data arrived', async () => {
    saveState('admin', { sortKey: 'extension', sortDescending: true })

    const table = mountTable({ ready: false })
    table.sortDescending.value = false
    table.sortKey.value = 'name'
    table.text.value = 'typed'
    table.ready.value = true
    await nextTick()

    expect(table.text.value).toBe('typed')
    expect(table.sortKey.value).toBe('extension')
  })

  it('should save only the values that differ from the defaults', async () => {
    const table = mountTable()

    table.sortKey.value = 'extension'
    table.pageSize.value = 50
    await nextTick()

    expect(readViewState('table', 'admin')).toEqual({ sortKey: 'extension', pageSize: 50 })
  })

  it('should remove the saved state when the filters go back to the defaults', async () => {
    saveState('admin', { text: 'anna', status: ['enabled'] })
    const table = mountTable()
    await nextTick()

    table.text.value = ''
    table.status.value = [{ id: 'any', label: 'Any' }]
    await nextTick()

    expect(preferencesOf('admin')).not.toHaveProperty('tableViewState')
  })

  it('should save the text filter after a pause in typing', async () => {
    vi.useFakeTimers()
    const table = mountTable()

    table.text.value = 'an'
    await nextTick()
    vi.advanceTimersByTime(TEXT_FILTER_SAVE_DELAY - 1)
    expect(readViewState('table', 'admin')).toEqual({})

    table.text.value = 'anna'
    await nextTick()
    vi.advanceTimersByTime(TEXT_FILTER_SAVE_DELAY)

    expect(readViewState('table', 'admin')).toEqual({ text: 'anna' })
  })

  it('should save the pending text filter when the page closes', async () => {
    vi.useFakeTimers()
    const table = mountTable()

    table.text.value = 'anna'
    await nextTick()
    table.scope.stop()

    expect(readViewState('table', 'admin')).toEqual({ text: 'anna' })
  })

  it('should keep the state of each user separate', async () => {
    saveState('other', { sortKey: 'extension' })

    const table = mountTable()
    await nextTick()
    expect(table.sortKey.value).toBe('name')

    table.sortDescending.value = true
    await nextTick()

    expect(readViewState('table', 'admin')).toEqual({ sortDescending: true })
    expect(readViewState('table', 'other')).toEqual({ sortKey: 'extension' })
  })

  it('should not save the state after the user signs out', async () => {
    vi.useFakeTimers()
    const table = mountTable()

    table.text.value = 'anna'
    await nextTick()
    useLoginStore().credentials = { user: 'other', hash: 'secret' }
    table.scope.stop()

    expect(readViewState('table', 'admin')).toEqual({})
    expect(readViewState('table', 'other')).toEqual({})
  })

  it('should do nothing without a signed-in user', async () => {
    localStorage.clear()

    const table = mountTable()
    table.sortKey.value = 'extension'
    await nextTick()

    expect(localStorage.length).toBe(0)
  })

  it('should use the defaults when the saved preferences are corrupted', async () => {
    localStorage.setItem('preferences-admin', '{not json')

    const table = mountTable()
    await nextTick()

    expect(table.sortKey.value).toBe('name')
  })

  it('should keep working when the storage refuses reads and writes', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    const table = mountTable()

    table.sortKey.value = 'extension'
    await nextTick()

    expect(table.sortKey.value).toBe('extension')
  })
})
