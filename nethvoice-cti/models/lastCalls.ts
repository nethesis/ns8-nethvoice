// Copyright (C) 2024 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createModel } from '@rematch/core'
import type { RootModel } from '.'
import type { LastCallsSortChoice } from '../lib/lastCallsSort'

interface DefaultState {
  isReload: boolean
  // incremented at every reload asked: the panels that see the same reload
  // share one load (see lib/serialLoader)
  reloadSeq: number
  // the sort chosen in the panel, shared by its two mounts (see lib/lastCallsSort)
  sortChoice: LastCallsSortChoice | null
}

const defaultState: DefaultState = {
    isReload: false,
    reloadSeq: 0,
    sortChoice: null,
}

export const lastCalls = createModel<RootModel>()({
  state: defaultState,
  reducers: {
    setReloadLastCalls: (state, isReload: boolean) => {
      if (isReload && !state.isReload) {
        state.reloadSeq += 1
      }
      state.isReload = isReload
      return state
    },
    setSortChoice: (state, sortChoice: LastCallsSortChoice) => {
      state.sortChoice = sortChoice
      return state
    },
    reset: () => {
      return defaultState
    },
  },
})
