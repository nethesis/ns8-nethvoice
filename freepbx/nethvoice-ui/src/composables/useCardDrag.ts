//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { computed, onScopeDispose, ref } from 'vue'
import { useEventListener, useRafFn } from '@vueuse/core'
import {
  findCardAt,
  getAutoScrollStep,
  moveCardTo,
  type CardBox,
  type DashboardCardId,
} from '@/lib/dashboard/layout'

const MOUSE_ACTIVATION_DISTANCE = 4

const TOUCH_ACTIVATION_DELAY = 250

const TOUCH_TOLERANCE = 8

const TOP_BAR_HEIGHT = 64

type DragSession = {
  card: DashboardCardId
  pointerId: number
  pointerType: string
  handle: HTMLElement
  left: number
  top: number
  active: boolean
  timer?: number
}

type CardDragOptions = {
  grid: () => HTMLElement | null | undefined
  order: () => DashboardCardId[]
  onDrop: (order: DashboardCardId[], card: DashboardCardId) => void
}

export function useCardDrag({ grid, order, onDrop }: CardDragOptions) {
  const draggedCard = ref<DashboardCardId | null>(null)
  const previewOrder = ref<DashboardCardId[] | null>(null)
  const origin = ref({ left: 0, top: 0, width: 0, height: 0 })
  const start = ref({ x: 0, y: 0 })
  const pointer = ref({ x: 0, y: 0 })
  let session: DragSession | null = null
  let lastTarget: DashboardCardId | null = null

  const floatingStyle = computed(() => ({
    left: `${origin.value.left + pointer.value.x - start.value.x}px`,
    top: `${origin.value.top + pointer.value.y - start.value.y}px`,
    width: `${origin.value.width}px`,
    height: `${origin.value.height}px`,
  }))

  const placeholderStyle = computed(() => ({ minHeight: `${origin.value.height}px` }))

  const readBoxes = (element: HTMLElement): CardBox[] =>
    Array.from(element.querySelectorAll<HTMLElement>(':scope > [data-card]')).map((item) => ({
      card: item.dataset.card as DashboardCardId,
      left: item.offsetLeft,
      top: item.offsetTop,
      width: item.offsetWidth,
      height: item.offsetHeight,
    }))

  function follow() {
    const element = grid()
    const dragged = draggedCard.value

    if (!element || !dragged || !previewOrder.value) {
      return
    }
    const { left, top } = element.getBoundingClientRect()
    const target = findCardAt(
      readBoxes(element),
      pointer.value.x - left,
      pointer.value.y - top,
      dragged,
    )

    if (target !== null && target !== lastTarget) {
      previewOrder.value = moveCardTo(previewOrder.value, dragged, target)
    }
    lastTarget = target
  }

  const autoScroll = useRafFn(
    () => {
      const step = getAutoScrollStep(pointer.value.y, TOP_BAR_HEIGHT, window.innerHeight)

      if (step !== 0) {
        window.scrollBy(0, step)
        follow()
      }
    },
    { immediate: false },
  )

  function finish() {
    if (session?.timer !== undefined) {
      window.clearTimeout(session.timer)
    }
    autoScroll.pause()
    session = null
    lastTarget = null
    draggedCard.value = null
    previewOrder.value = null
  }

  function activate() {
    const element = grid()

    if (!session || !element) {
      finish()
      return
    }
    const item = element.querySelector<HTMLElement>(`:scope > [data-card="${session.card}"]`)

    if (!item) {
      finish()
      return
    }
    try {
      session.handle.setPointerCapture(session.pointerId)
    } catch {
      finish()
      return
    }
    const { width, height } = getComputedStyle(item)

    origin.value = {
      left: session.left,
      top: session.top,
      width: parseFloat(width),
      height: parseFloat(height),
    }
    session.active = true
    previewOrder.value = [...order()]
    draggedCard.value = session.card
    autoScroll.resume()
  }

  function startDrag(event: PointerEvent, card: DashboardCardId) {
    if (
      session?.active ||
      !event.isPrimary ||
      (event.pointerType === 'mouse' && event.button !== 0) ||
      !(event.currentTarget instanceof HTMLElement)
    ) {
      return
    }
    finish()
    const item = grid()?.querySelector<HTMLElement>(`:scope > [data-card="${card}"]`)

    if (!item) {
      return
    }
    const { left, top } = item.getBoundingClientRect()

    start.value = { x: event.clientX, y: event.clientY }
    pointer.value = start.value
    session = {
      card,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      handle: event.currentTarget,
      left,
      top,
      active: false,
    }

    if (event.pointerType === 'touch') {
      session.timer = window.setTimeout(activate, TOUCH_ACTIVATION_DELAY)
    }
  }

  function drop() {
    const dragged = draggedCard.value
    const next = previewOrder.value
    const current = order()

    finish()

    if (dragged && next && next.some((card, index) => card !== current[index])) {
      onDrop(next, dragged)
    }
  }

  useEventListener(window, 'pointermove', (event: PointerEvent) => {
    if (!session || event.pointerId !== session.pointerId) {
      return
    }
    pointer.value = { x: event.clientX, y: event.clientY }

    if (session.active) {
      follow()
      return
    }
    const distance = Math.hypot(event.clientX - start.value.x, event.clientY - start.value.y)

    if (session.pointerType === 'touch') {
      if (distance > TOUCH_TOLERANCE) {
        finish()
      }
    } else if (distance >= MOUSE_ACTIVATION_DISTANCE) {
      activate()
      follow()
    }
  })

  useEventListener(window, 'pointerup', (event: PointerEvent) => {
    if (session && event.pointerId === session.pointerId) {
      if (session.active) {
        drop()
      } else {
        finish()
      }
    }
  })

  useEventListener(window, 'pointercancel', (event: PointerEvent) => {
    if (session && event.pointerId === session.pointerId) {
      finish()
    }
  })

  useEventListener(window, 'keydown', (event: KeyboardEvent) => {
    if (event.key === 'Escape' && session?.active) {
      event.preventDefault()
      event.stopPropagation()
      finish()
    }
  })

  useEventListener(window, 'blur', finish)

  useEventListener(window, 'contextmenu', (event: Event) => {
    if (session?.pointerType === 'touch') {
      event.preventDefault()
    }
  })

  onScopeDispose(finish)

  return { draggedCard, previewOrder, floatingStyle, placeholderStyle, startDrag }
}
