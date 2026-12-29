//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import i18n, { loadLocaleMessages } from '@/i18n'
import UpdatingTableContainer from './UpdatingTableContainer.vue'

beforeAll(async () => {
  await loadLocaleMessages('en')
  i18n.global.locale.value = 'en'
})

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

const mountContainer = (updating: boolean) =>
  mount(UpdatingTableContainer, {
    props: { updating },
    slots: { default: '<table data-test="table" />' },
    global: { plugins: [i18n] },
  })

describe('UpdatingTableContainer', () => {
  it('keeps the table and shows the bar only when the refresh lasts', async () => {
    const container = mountContainer(true)
    expect(container.find('[data-test="table"]').exists()).toBe(true)
    expect(container.find('[role="status"]').exists()).toBe(false)

    await vi.advanceTimersByTimeAsync(500)
    const status = container.find('[role="status"]')
    expect(status.exists()).toBe(true)
    expect(status.text()).toBe('Updating…')

    await container.setProps({ updating: false })
    await vi.advanceTimersByTimeAsync(500)
    expect(container.find('[role="status"]').exists()).toBe(false)
  })

  it('shows nothing for a quick refresh', async () => {
    const container = mountContainer(true)
    await vi.advanceTimersByTimeAsync(300)
    await container.setProps({ updating: false })
    await vi.advanceTimersByTimeAsync(1000)

    expect(container.find('[role="status"]').exists()).toBe(false)
  })
})
