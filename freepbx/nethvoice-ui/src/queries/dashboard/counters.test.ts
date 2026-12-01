//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest'
import { createApp, effectScope, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { getDashboardPhones } from '@/lib/dashboard/phones'
import { useDashboardCounter } from './counters'
import { useDashboardPhones } from './phones'

vi.mock('@/lib/dashboard/phones', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/dashboard/phones')>()),
  getDashboardPhones: vi.fn(),
}))

vi.mock('@/stores/login', () => ({ useLoginStore: () => ({ isAuthenticated: true }) }))

const flush = async () => {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve()
  }
  await nextTick()
}

describe('useDashboardCounter', () => {
  it('counts the physical phones from the phone status request', async () => {
    vi.mocked(getDashboardPhones).mockResolvedValue({
      provisioned: 1,
      pending: 0,
      unassigned: 2,
      failed: 0,
      unknown: 1,
      total: 4,
    })
    const pinia = createPinia()
    createApp({}).use(pinia).use(PiniaColada)
    setActivePinia(pinia)
    const scope = effectScope()
    const { counter, phones } = scope.run(() => ({
      counter: useDashboardCounter('physicalPhones'),
      phones: useDashboardPhones(() => true),
    }))!
    await flush()

    expect(getDashboardPhones).toHaveBeenCalledTimes(1)
    expect(counter.state.value).toMatchObject({ status: 'success', data: 4 })
    expect(phones.state.value.data?.unassigned).toBe(2)
    scope.stop()
  })
})
