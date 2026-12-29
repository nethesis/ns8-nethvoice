//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { AVATAR_KEY } from '@/lib/account/avatar'
import { useLoginStore } from '@/stores/login'
import AccountAvatar from './AccountAvatar.vue'

let wrapper: VueWrapper | undefined
let pinia: Pinia

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:picture')
  URL.revokeObjectURL = vi.fn()
  localStorage.setItem('secretkey', JSON.stringify({ user: 'mario.rossi', hash: 'invented' }))
  pinia = createPinia()
  setActivePinia(pinia)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  localStorage.clear()
})

const mountAvatar = async (picture: Blob | null) => {
  wrapper = mount(
    {
      components: { AccountAvatar },
      setup() {
        const loginStore = useLoginStore()
        useQueryCache().setQueryData([AVATAR_KEY, loginStore.username], picture)
      },
      template: '<AccountAvatar size="sm" />',
    },
    { global: { plugins: [pinia, PiniaColada] } },
  )
  await flushPromises()
  return wrapper
}

describe('AccountAvatar', () => {
  it('shows the initial of the account without a picture', async () => {
    const avatar = await mountAvatar(null)

    expect(avatar.find('img').exists()).toBe(false)
    expect(avatar.text()).toBe('M')
  })

  it('shows the picture of the account', async () => {
    const avatar = await mountAvatar(new Blob(['png'], { type: 'image/png' }))

    expect(avatar.find('img').attributes('src')).toBe('blob:picture')
    expect(avatar.text()).toBe('')
  })
})
