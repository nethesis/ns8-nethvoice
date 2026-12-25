//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import i18n, { loadLocaleMessages } from '@/i18n'
import { parseRuntimeConfig, useRuntimeConfigStore } from '@/stores/runtimeConfig'
import SetupPbxTimeZone from './SetupPbxTimeZone.vue'

let wrapper: VueWrapper | undefined

const mountTimeZone = (rawConfig: Record<string, string>, loaded = true) => {
  const pinia = createPinia()
  const runtimeConfigStore = useRuntimeConfigStore(pinia)
  runtimeConfigStore.config = parseRuntimeConfig(rawConfig)
  runtimeConfigStore.loaded = loaded
  wrapper = mount(SetupPbxTimeZone, { global: { plugins: [pinia, i18n] } })
  return wrapper
}

const values = (timeZone: VueWrapper) => timeZone.findAll('dd').map((item) => item.text())

beforeEach(async () => {
  await loadLocaleMessages('en')
  i18n.global.locale.value = 'en'
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-01T12:00:30Z'))
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.useRealTimers()
})

describe('SetupPbxTimeZone', () => {
  it('should show the PBX time zone and the current time there', () => {
    const timeZone = mountTimeZone({ TIMEZONE: 'Europe/Rome' })

    expect(timeZone.findAll('dt').map((item) => item.text())).toEqual([
      'PBX time zone',
      'Current time',
    ])
    expect(values(timeZone)).toEqual(['Europe/Rome', 'Dec 1, 2026, 1:00 PM'])
    expect(timeZone.text()).toContain(
      'To change the time zone, edit the settings of the NethVoice application in NethServer 8.',
    )
    expect(timeZone.find('input').exists()).toBe(false)
  })

  it('should keep the current time up to date', async () => {
    const timeZone = mountTimeZone({ TIMEZONE: 'Europe/Rome' })

    await vi.advanceTimersByTimeAsync(30_000)
    expect(values(timeZone)[1]).toBe('Dec 1, 2026, 1:01 PM')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(values(timeZone)[1]).toBe('Dec 1, 2026, 1:02 PM')
  })

  it('should update the time only when a new minute starts', async () => {
    const timeZone = mountTimeZone({ TIMEZONE: 'Europe/Rome' })

    await vi.advanceTimersToNextTimerAsync()
    expect(new Date().toISOString()).toBe('2026-12-01T12:01:00.000Z')
    expect(values(timeZone)[1]).toBe('Dec 1, 2026, 1:01 PM')
    await vi.advanceTimersToNextTimerAsync()
    expect(new Date().toISOString()).toBe('2026-12-01T12:02:00.000Z')
    expect(vi.getTimerCount()).toBe(1)
  })

  it('should let a long time zone break only between its parts', () => {
    const zone = mountTimeZone({ TIMEZONE: 'America/Argentina/ComodRivadavia' }).findAll('dd')[0]!

    expect(zone.text()).toBe('America/Argentina/ComodRivadavia')
    expect(zone.findAll('wbr')).toHaveLength(2)
  })

  it('should follow the interface language', async () => {
    i18n.global.locale.value = 'it'
    await loadLocaleMessages('it')
    const timeZone = mountTimeZone({ TIMEZONE: 'Europe/Rome' })

    expect(values(timeZone)).toEqual(['Europe/Rome', '1 dic 2026, 13:00'])
    expect(timeZone.text()).toContain('Fuso orario del centralino')
  })

  it('should stop the clock when it is removed', () => {
    mountTimeZone({ TIMEZONE: 'Europe/Rome' })
    expect(vi.getTimerCount()).toBeGreaterThan(0)

    wrapper?.unmount()
    wrapper = undefined
    expect(vi.getTimerCount()).toBe(0)
  })

  it('should say the time zone is not available when the PBX does not give one', () => {
    expect(values(mountTimeZone({}))).toEqual(['Not available', 'Not available'])
  })

  it('should not show a time for a time zone it does not know', () => {
    expect(values(mountTimeZone({ TIMEZONE: 'Mars/Olympus_Mons' }))).toEqual([
      'Mars/Olympus_Mons',
      'Not available',
    ])
  })

  it('should wait for the runtime configuration', () => {
    const timeZone = mountTimeZone({ TIMEZONE: 'Europe/Rome' }, false)

    expect(timeZone.text()).not.toContain('Europe/Rome')
    expect(timeZone.text()).not.toContain('Not available')
  })

  it('should name the brand in the helper text', () => {
    expect(mountTimeZone({ BRAND_NAME: 'Acme Voice', TIMEZONE: 'UTC' }).text()).toContain(
      'edit the settings of the Acme Voice application in NethServer 8.',
    )
  })
})
