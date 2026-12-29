//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { useOpenedReadOnly } from './useOpenedReadOnly'

describe('useOpenedReadOnly', () => {
  const setup = (shown = false, readOnly = false) => {
    const isShown = ref(shown)
    const access = ref(readOnly)
    const scope = effectScope()
    const opened = scope.run(() =>
      useOpenedReadOnly(
        () => isShown.value,
        () => access.value,
      ),
    )!
    return { isShown, access, opened }
  }

  it('should follow the access while the drawer is closed', async () => {
    const { access, opened } = setup()

    access.value = true
    await nextTick()

    expect(opened.value).toBe(true)
  })

  it('should keep the access of the opening until the drawer closes', async () => {
    const { isShown, access, opened } = setup()

    isShown.value = true
    await nextTick()
    access.value = true
    await nextTick()

    expect(opened.value).toBe(false)

    isShown.value = false
    await nextTick()

    expect(opened.value).toBe(true)
  })

  it('should keep a details drawer read-only when the access is given back', async () => {
    const { isShown, access, opened } = setup(true, true)

    access.value = false
    await nextTick()

    expect(opened.value).toBe(true)

    isShown.value = false
    isShown.value = true
    await nextTick()

    expect(opened.value).toBe(false)
  })

  it('should read the current access when the access and the opening change together', () => {
    const { isShown, access, opened } = setup()

    access.value = true
    isShown.value = true

    expect(opened.value).toBe(true)
  })
})
