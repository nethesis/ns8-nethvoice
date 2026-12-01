//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import i18n from '@/i18n'
import DashboardDragHandle from './DashboardDragHandle.vue'

let wrapper: VueWrapper | undefined

const mountHandle = (dragging = false) => {
  wrapper = mount(DashboardDragHandle, {
    props: { card: 'Devices', dragging },
    global: { plugins: [i18n] },
    attachTo: document.body,
  })
  return wrapper
}

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

describe('DashboardDragHandle', () => {
  it('should cover the card header with a button named after the card', () => {
    const button = mountHandle().get('[data-testid="drag-handle"]')

    expect(button.attributes('aria-label')).toBe('Move Devices')
    expect(button.classes()).toEqual(
      expect.arrayContaining(['absolute', 'inset-x-0', 'top-0', 'h-14', 'cursor-grab']),
    )
  })

  it('should emit the pointer that grabs the header', async () => {
    const handle = mountHandle()

    await handle.get('[data-testid="drag-handle"]').trigger('pointerdown', { button: 0 })

    expect(handle.emitted('grab')).toHaveLength(1)
    expect(handle.emitted('grab')?.[0][0]).toBeInstanceOf(Event)
  })

  it('should move the card with the arrow keys', async () => {
    const handle = mountHandle()
    const button = handle.get('[data-testid="drag-handle"]')

    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter']) {
      await button.trigger('keydown', { key })
    }

    expect(handle.emitted('move')).toEqual([['up'], ['down'], ['previous'], ['next']])
  })

  it('should ignore the arrow keys and stop touch scrolling while the card is dragged', async () => {
    const handle = mountHandle(true)
    const button = handle.get('[data-testid="drag-handle"]')
    const touchMove = new Event('touchmove', { cancelable: true })

    await button.trigger('keydown', { key: 'ArrowLeft' })
    button.element.dispatchEvent(touchMove)

    expect(handle.emitted('move')).toBeUndefined()
    expect(touchMove.defaultPrevented).toBe(true)
    expect(button.classes()).toContain('cursor-grabbing')
  })

  it('should let the page scroll on touch when the card is not dragged', () => {
    const button = mountHandle().get('[data-testid="drag-handle"]')
    const touchMove = new Event('touchmove', { cancelable: true })

    button.element.dispatchEvent(touchMove)

    expect(touchMove.defaultPrevented).toBe(false)
  })
})
