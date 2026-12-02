//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { computed, ref, watch } from 'vue'

export const useOpenedReadOnly = (isShown: () => boolean, readOnly: () => boolean) => {
  const opened = ref(readOnly())

  watch(
    readOnly,
    (value) => {
      if (!isShown()) {
        opened.value = value
      }
    },
    { flush: 'sync' },
  )
  watch(
    isShown,
    (shown) => {
      if (!shown) {
        opened.value = readOnly()
      }
    },
    { flush: 'sync' },
  )
  return computed(() => (isShown() ? opened.value : readOnly()))
}
