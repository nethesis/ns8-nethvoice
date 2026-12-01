//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { NeListbox } from '@nethesis/vue-components'
import i18n from '@/i18n'
import { CREDENTIALS_STORAGE_KEY } from '@/lib/config'
import type { CallsHistory } from '@/lib/dashboard/calls'
import { formatPeriod, HOUR_MS } from '@/lib/dashboard/chart'
import DashboardHourlyCard from './DashboardHourlyCard.vue'

vi.mock('@unovis/ts', () => ({ AxisType: { X: 'x' }, CurveType: { MonotoneX: 'monotoneX' } }))

vi.mock('@unovis/vue', () => {
  const stub = defineComponent({
    setup:
      (_, { slots }) =>
      () =>
        h('div', slots.default?.()),
  })

  return {
    VisArea: stub,
    VisAxis: stub,
    VisCrosshair: stub,
    VisPlotband: stub,
    VisTooltip: stub,
    VisXYContainer: stub,
  }
})

const LAST_HOUR = new Date(2026, 10, 18, 11).getTime()

const HISTORY: CallsHistory = {
  range: '15d',
  historyStart: LAST_HOUR - 400 * HOUR_MS,
  series: Array.from({ length: 360 }, (_, index) => {
    const time = LAST_HOUR - (359 - index) * HOUR_MS

    return { time, calls: new Date(time).getHours() === 9 ? 4 : 1 }
  }),
}

const hoursBefore = (hours: number) => LAST_HOUR - hours * HOUR_MS

const periodOf = (start: number, end: number) => formatPeriod([start, end], 'en')

const preferencesOf = (username: string) =>
  JSON.parse(localStorage.getItem(`preferences-${username}`) || '{}')

let wrapper: VueWrapper | undefined

const mountCard = async () => {
  const pinia = createPinia()
  createApp({}).use(pinia).use(PiniaColada)
  wrapper = mount(DashboardHourlyCard, {
    props: { history: HISTORY },
    global: {
      plugins: [pinia, PiniaColada, i18n],
    },
  })
  await flushPromises()
  return wrapper
}

const chartOf = (card: VueWrapper) => card.get('[data-testid="hourly-chart"]')

const selectedOf = (card: VueWrapper) =>
  card.get('[data-testid="hourly-calls-range"] button').text()

const visiblePeriodOf = (card: VueWrapper) =>
  card.find('[data-testid="hourly-calls-period"]').exists()
    ? card.get('[data-testid="hourly-calls-period"]').text()
    : null

const selectRange = async (card: VueWrapper, id: string) => {
  card.findComponent(NeListbox).vm.$emit('update:modelValue', id)
  await flushPromises()
}

const press = async (card: VueWrapper, key: string) => {
  await chartOf(card).trigger('keydown', { key })
  await flushPromises()
}

describe('DashboardHourlyCard', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem(CREDENTIALS_STORAGE_KEY, JSON.stringify({ user: 'admin', hash: 'x' }))
    i18n.global.locale.value = 'en'
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
  })

  it('should show the last 15 days by default', async () => {
    const card = await mountCard()

    expect(selectedOf(card)).toBe('Last 15 days')
    expect(chartOf(card).attributes('aria-label')).toMatch(
      `${periodOf(hoursBefore(359), LAST_HOUR)}: `,
    )
    expect(card.findComponent(NeListbox).props('modelValue')).toBe('15d')
    expect(visiblePeriodOf(card)).toBeNull()
    expect(localStorage.getItem('preferences-admin')).toBeNull()
  })

  it('should show the chosen period and remember it', async () => {
    const card = await mountCard()

    await selectRange(card, '24h')

    expect(selectedOf(card)).toBe('Last 24 hours')
    expect(chartOf(card).attributes('aria-label')).toBe(
      `${periodOf(hoursBefore(23), LAST_HOUR)}: 27 calls, busiest hour Wed, Nov 18, 09:00 with 4`,
    )
    expect(preferencesOf('admin').dashboardCallsRange).toBe('24h')

    wrapper?.unmount()
    const remounted = await mountCard()
    expect(selectedOf(remounted)).toBe('Last 24 hours')
  })

  it('should zoom inside the chosen period and show a custom period', async () => {
    const card = await mountCard()
    await selectRange(card, '24h')

    await press(card, '+')

    expect(visiblePeriodOf(card)).toBe(periodOf(hoursBefore(17), hoursBefore(6)))
    expect(selectedOf(card)).toBe('Custom')
    expect(card.findComponent(NeListbox).props('modelValue')).toBe('custom')
    expect(card.findComponent(NeListbox).props('options')).toContainEqual({
      id: 'custom',
      label: 'Custom',
      disabled: true,
    })

    await press(card, 'ArrowLeft')
    await press(card, 'ArrowLeft')
    await press(card, 'ArrowLeft')

    expect(visiblePeriodOf(card)).toBe(periodOf(hoursBefore(23), hoursBefore(12)))
  })

  it('should go back to the chosen period when the zoom is reset', async () => {
    const card = await mountCard()
    await selectRange(card, '7d')
    await press(card, '+')
    expect(selectedOf(card)).toBe('Custom')

    await press(card, 'Escape')

    expect(visiblePeriodOf(card)).toBeNull()
    expect(selectedOf(card)).toBe('Last 7 days')
    expect(chartOf(card).attributes('aria-label')).toMatch(
      `${periodOf(hoursBefore(167), LAST_HOUR)}: `,
    )

    await press(card, '+')
    await card.get('[data-testid="hourly-calls-reset-zoom"]').trigger('click')

    expect(visiblePeriodOf(card)).toBeNull()
    expect(selectedOf(card)).toBe('Last 7 days')
  })

  it('should drop the zoom when a period is chosen, the same one included', async () => {
    const card = await mountCard()
    await press(card, '+')
    expect(selectedOf(card)).toBe('Custom')

    await selectRange(card, '15d')

    expect(visiblePeriodOf(card)).toBeNull()
    expect(selectedOf(card)).toBe('Last 15 days')

    await press(card, '+')
    await selectRange(card, '24h')

    expect(visiblePeriodOf(card)).toBeNull()
    expect(chartOf(card).attributes('aria-label')).toMatch(
      `${periodOf(hoursBefore(23), LAST_HOUR)}: `,
    )
  })

  it('should ignore an empty or a custom selection', async () => {
    const card = await mountCard()
    await selectRange(card, '24h')

    await selectRange(card, '')
    await selectRange(card, 'custom')

    expect(selectedOf(card)).toBe('Last 24 hours')
    expect(preferencesOf('admin').dashboardCallsRange).toBe('24h')
  })

  it('should hide the period without calls recorded', () => {
    const pinia = createPinia()
    wrapper = mount(DashboardHourlyCard, {
      props: { history: { ...HISTORY, historyStart: null } },
      global: { plugins: [pinia, PiniaColada, i18n] },
    })

    expect(wrapper.find('[data-testid="hourly-calls-range"]').exists()).toBe(false)
  })
})
