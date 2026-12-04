//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { computed } from 'vue'
import {
  breakpointsTailwind,
  useBreakpoints,
  useElementSize,
  type MaybeComputedElementRef,
} from '@vueuse/core'

export const COMPACT_TABLE_WIDTH = 1024

export type TableBreakpoint = keyof typeof breakpointsTailwind

export const useCompactTable = (
  table: MaybeComputedElementRef,
  cardBreakpoint: TableBreakpoint = 'xl',
) => {
  const { width } = useElementSize(table)
  const showsTable = useBreakpoints(breakpointsTailwind).greaterOrEqual(cardBreakpoint)

  return computed(() => showsTable.value && width.value > 0 && width.value < COMPACT_TABLE_WIDTH)
}
