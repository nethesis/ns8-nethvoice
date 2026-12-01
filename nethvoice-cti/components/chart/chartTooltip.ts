// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

export type ChartTooltipRow = {
  label: string
  value: string
  color?: string
}

const append = (parent: HTMLElement, tag: string, className: string, text?: string) => {
  const element = document.createElement(tag)
  element.className = className
  if (text !== undefined) {
    element.textContent = text
  }
  parent.appendChild(element)
  return element
}

export const buildChartTooltip = (title: string, rows: ChartTooltipRow[]): HTMLElement => {
  const root = document.createElement('div')
  root.className = 'flex flex-col gap-1 text-sm max-w-xs'

  if (title) {
    append(root, 'div', 'font-normal text-gray-300 dark:text-gray-600', title)
  }
  rows.forEach((row) => {
    const line = append(root, 'div', 'flex items-center gap-2')
    if (row.color) {
      const key = append(line, 'span', 'h-0.5 w-3 shrink-0 rounded-full')
      key.style.backgroundColor = row.color
    }
    append(line, 'span', 'font-medium', row.value)
    append(line, 'span', 'font-normal text-gray-300 dark:text-gray-600 truncate', row.label)
  })
  return root
}
