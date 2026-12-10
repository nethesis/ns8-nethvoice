// Copyright (C) 2024 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createModel } from '@rematch/core'
import type { RootModel } from '.'

interface DefaultState {
  isReload: boolean
  // incremented at every reload asked: the panels that see the same reload
  // share one load (see lib/serialLoader)
  reloadSeq: number
}

const defaultState: DefaultState = {
    isReload: false,
    reloadSeq: 0,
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
    reset: () => {
      return defaultState
    },
  },
})
