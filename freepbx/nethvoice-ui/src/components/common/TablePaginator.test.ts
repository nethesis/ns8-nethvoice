//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import i18n from '@/i18n'
import TablePaginator from './TablePaginator.vue'

const mountPaginator = (totalRows: number) =>
  mount(TablePaginator, {
    props: { totalRows, pageNum: 1, pageSize: 10 },
    global: { plugins: [i18n] },
  })

describe('TablePaginator', () => {
  it('shows nothing while there are no rows, as during loading', () => {
    const wrapper = mountPaginator(0)
    expect(wrapper.find('nav').exists()).toBe(false)
    expect(wrapper.text()).toBe('')
  })

  it('shows the range when there are rows', () => {
    const wrapper = mountPaginator(12)
    expect(wrapper.find('nav').exists()).toBe(true)
    expect(wrapper.text()).toContain('1 - 10')
  })
})
