//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

export const DASHBOARD_CARDS = [
  'presence',
  'devices',
  'phoneStatus',
  'callsSummary',
  'calls',
  'hourlyCalls',
  'trunks',
  'inboundRoutes',
] as const

export type DashboardCardId = (typeof DASHBOARD_CARDS)[number]

const isDashboardCard = (value: unknown): value is DashboardCardId =>
  typeof value === 'string' && (DASHBOARD_CARDS as readonly string[]).includes(value)

export const normalizeCardOrder = (saved: unknown): DashboardCardId[] => {
  const known = Array.isArray(saved) ? saved.filter(isDashboardCard) : []
  const unique = [...new Set(known)]

  return [...unique, ...DASHBOARD_CARDS.filter((card) => !unique.includes(card))]
}

export const moveCardTo = (
  order: DashboardCardId[],
  card: DashboardCardId,
  target: DashboardCardId,
): DashboardCardId[] => {
  const from = order.indexOf(card)
  const to = order.indexOf(target)

  if (from === -1 || to === -1 || from === to) {
    return order
  }
  const next = order.filter((item) => item !== card)
  next.splice(to, 0, card)
  return next
}

export const moveCardBy = (
  order: DashboardCardId[],
  visible: DashboardCardId[],
  card: DashboardCardId,
  offset: number,
): DashboardCardId[] => {
  const index = visible.indexOf(card)
  const target = visible[index + offset]

  if (index === -1 || target === undefined) {
    return order
  }
  return moveCardTo(order, card, target)
}

export type CardRect = {
  card: DashboardCardId
  top: number
  left: number
  width: number
}

export type VerticalDirection = 'up' | 'down'

export type CardMoveDirection = VerticalDirection | 'previous' | 'next'

const ROW_TOLERANCE = 1

const centerOf = (rect: CardRect) => rect.left + rect.width / 2

export const findCardInAdjacentRow = (
  rects: CardRect[],
  card: DashboardCardId,
  direction: VerticalDirection,
): DashboardCardId | null => {
  const current = rects.find((rect) => rect.card === card)

  if (!current) {
    return null
  }
  const candidates = rects.filter((rect) =>
    direction === 'down'
      ? rect.top > current.top + ROW_TOLERANCE
      : rect.top < current.top - ROW_TOLERANCE,
  )

  if (!candidates.length) {
    return null
  }
  const rowTops = candidates.map((rect) => rect.top)
  const rowTop = direction === 'down' ? Math.min(...rowTops) : Math.max(...rowTops)
  const row = candidates.filter((rect) => Math.abs(rect.top - rowTop) <= ROW_TOLERANCE)
  const currentCenter = centerOf(current)

  return row.reduce((closest, rect) =>
    Math.abs(centerOf(rect) - currentCenter) < Math.abs(centerOf(closest) - currentCenter)
      ? rect
      : closest,
  ).card
}

export type CardBox = {
  card: DashboardCardId
  left: number
  top: number
  width: number
  height: number
}

export const findCardAt = (
  boxes: CardBox[],
  x: number,
  y: number,
  dragged: DashboardCardId,
): DashboardCardId | null =>
  boxes.find(
    (box) =>
      box.card !== dragged &&
      x >= box.left &&
      x < box.left + box.width &&
      y >= box.top &&
      y < box.top + box.height,
  )?.card ?? null

const AUTO_SCROLL_EDGE = 48

const AUTO_SCROLL_MAX_STEP = 16

export const getAutoScrollStep = (y: number, top: number, bottom: number): number => {
  const speed = (depth: number) =>
    Math.ceil((Math.min(depth, AUTO_SCROLL_EDGE) / AUTO_SCROLL_EDGE) * AUTO_SCROLL_MAX_STEP)

  if (y < top + AUTO_SCROLL_EDGE) {
    return -speed(top + AUTO_SCROLL_EDGE - y)
  }
  if (y > bottom - AUTO_SCROLL_EDGE) {
    return speed(y - bottom + AUTO_SCROLL_EDGE)
  }
  return 0
}
