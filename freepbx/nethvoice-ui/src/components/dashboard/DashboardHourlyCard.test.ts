//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h } from 'vue'
import { flushPromises, mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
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

const hoursOf = (calls: (time: number) => number) =>
  Array.from({ length: 360 }, (_, index) => {
    const time = LAST_HOUR - (359 - index) * HOUR_MS

    return { time, calls: calls(time) }
  })

const SALES = hoursOf((time) => (new Date(time).getHours() === 9 ? 3 : 1))

const SUPPORT = hoursOf((time) => (new Date(time).getHours() === 9 ? 1 : 0))

const HISTORY: CallsHistory = {
  range: '15d',
  historyStart: LAST_HOUR - 400 * HOUR_MS,
  queueCount: 3,
  queues: [
    { id: '402', name: 'Support <team>', total: 15, series: SUPPORT },
    { id: '401', name: 'Sales', total: 390, series: SALES },
  ],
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

const legendText = (item: DOMWrapper<Element>) =>
  item
    .findAll('span')
    .map((span) => span.text())
    .join(' ')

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

  it('should show a legend and a table with the calls of each queue in the period', async () => {
    const card = await mountCard()
    const legend = card.get('[data-testid="hourly-chart-legend"]')

    expect(legend.attributes('aria-label')).toBe('Queues')
    expect(legend.findAll('li').map((item) => legendText(item))).toEqual([
      'Sales (401) 390',
      'Support <team> (402) 15',
    ])
    const rows = card.findAll('[data-testid="hourly-chart-table"] tbody tr')

    expect(rows.map((row) => row.find('th').text())).toEqual([
      'Sales (401)',
      'Support <team> (402)',
    ])
    expect(rows[0].findAll('td')[0].text()).toBe('390')

    await selectRange(card, '24h')

    expect(legend.findAll('li').map((item) => legendText(item))).toEqual([
      'Sales (401) 26',
      'Support <team> (402) 1',
    ])
  })

  it('should name a queue without a name by its number and fold the queues past the sixth', async () => {
    const queues = Array.from({ length: 7 }, (_, index) => ({
      id: `41${index}`,
      name: index === 0 ? null : `Queue team ${index}`,
      total: 70 - index,
      series: hoursOf(() => (index === 0 ? 2 : 1)),
    }))
    const pinia = createPinia()
    wrapper = mount(DashboardHourlyCard, {
      props: { history: { ...HISTORY, queueCount: 7, queues } },
      global: { plugins: [pinia, PiniaColada, i18n] },
    })
    await flushPromises()
    const labels = wrapper
      .findAll('[data-testid="hourly-chart-legend"] li')
      .map((item) => legendText(item))

    expect(labels).toHaveLength(6)
    expect(labels[0]).toBe('Queue 410 720')
    expect(labels[5]).toBe('2 other queues 720')
  })

  it('should explain that there are no queues', () => {
    const pinia = createPinia()
    wrapper = mount(DashboardHourlyCard, {
      props: { history: { ...HISTORY, queueCount: 0, queues: [] } },
      global: { plugins: [pinia, PiniaColada, i18n] },
    })

    expect(wrapper.get('[data-testid="hourly-calls-no-queues"]').text()).toContain('No queues')
    expect(wrapper.find('[data-testid="hourly-chart"]').exists()).toBe(false)
  })

  it('should explain that only the calls entering a queue are counted', () => {
    const pinia = createPinia()
    wrapper = mount(DashboardHourlyCard, {
      props: { history: { ...HISTORY, queues: [] } },
      global: { plugins: [pinia, PiniaColada, i18n] },
    })

    expect(wrapper.get('[data-testid="hourly-calls-empty"]').text()).toContain(
      'Only the calls that enter a queue are counted.',
    )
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
