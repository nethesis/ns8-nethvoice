//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

export const MIN_SEARCH_LENGTH = 2

export const DEFAULT_PAGE_SIZE = 10

export const PAGE_SIZES = [5, 10, 25, 50, 100]

export type Focusable = { focus(): void }

export const focusUnlessFocusedWithin = (
  container: Element | null | undefined,
  target: Focusable | null | undefined,
) => {
  if (!container?.contains(document.activeElement)) {
    target?.focus()
  }
}

export const normalize = (str: string) => {
  return str.toLowerCase().replace(/\s+/g, '_')
}

export const foldText = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()

export const matchesText = (filter: string, ...values: (string | number | null | undefined)[]) => {
  const needle = foldText(filter)

  if (!needle) {
    return true
  }
  return values.some((value) => foldText(String(value ?? '')).includes(needle))
}

export const paginate = <T>(items: T[], pageNum: number, pageSize: number): T[] => {
  const start = (pageNum - 1) * pageSize
  return items.slice(start, start + pageSize)
}

export const compareNatural = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

export const stripTrailingPeriod = (value: string) => value.trim().replace(/\.+$/, '')

export const abbreviateNumber = (
  value: number,
  locale = navigator.language,
  minValue = 10_000,
  decimals = 1,
): string => {
  if (Math.abs(value) < minValue) {
    return String(value)
  }
  return new Intl.NumberFormat(locale, {
    notation: 'compact',
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  }).format(value)
}

export const editablePlaceholder = (readOnly: boolean, placeholder: string): string =>
  readOnly ? '' : placeholder

// NeCombobox keeps the label of the chosen option in its input, and what is typed is added to it:
// selecting it when the input gets the focus makes typing filter the options from scratch. After
// a click, the mouse button release would place the caret and drop the selection: it is skipped.
export const selectComboboxText = (event: FocusEvent) => {
  const input = event.target

  if (!(input instanceof HTMLInputElement) || input.getAttribute('role') !== 'combobox') {
    return
  }
  input.select()

  if (!input.matches(':focus-visible')) {
    input.addEventListener('mouseup', (release) => release.preventDefault(), { once: true })
  }
}
