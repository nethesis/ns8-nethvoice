//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, useTemplateRef } from 'vue'
import { mount } from '@vue/test-utils'
import { useCompactTable } from './useCompactTable'

type ResizeCallback = (entries: { contentRect: { width: number; height: number } }[]) => void

const observers: ResizeCallback[] = []

const resize = async (width: number) => {
  for (const callback of observers) {
    callback([{ contentRect: { width, height: 100 } }])
  }
  await nextTick()
}

const setup = async (viewportWidth: number, breakpoint?: 'lg' | 'xl') => {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: viewportWidth >= Number(/min-width:\s*(\d+)/.exec(query)?.[1] ?? 0),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  )
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeCallback) {
        observers.push(callback)
      }
      observe() {}
      disconnect() {}
    },
  )
  const wrapper = mount(
    defineComponent({
      setup() {
        const compact = useCompactTable(useTemplateRef('table'), breakpoint)
        return () => h('div', { ref: 'table' }, compact.value ? 'compact' : 'full')
      },
    }),
  )
  await nextTick()
  return wrapper
}

afterEach(() => {
  observers.length = 0
  vi.unstubAllGlobals()
})

describe('useCompactTable', () => {
  it('is compact when the table is narrower than 1024 px from its card breakpoint', async () => {
    const wrapper = await setup(1280)

    expect(wrapper.text()).toBe('full')
    await resize(914)
    expect(wrapper.text()).toBe('compact')
    await resize(1072)
    expect(wrapper.text()).toBe('full')
  })

  it('keeps every column in the cards below the card breakpoint', async () => {
    const wrapper = await setup(1024)

    await resize(658)
    expect(wrapper.text()).toBe('full')
  })

  it('follows the card breakpoint of the table', async () => {
    const wrapper = await setup(1024, 'lg')

    await resize(658)
    expect(wrapper.text()).toBe('compact')
  })
})
