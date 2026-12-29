//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { NeModal } from '@nethesis/vue-components'
import i18n from '@/i18n'
import { removeAdmin } from '@/lib/admins/admins'
import RemoveAdminModal from './RemoveAdminModal.vue'

vi.mock('@/lib/admins/admins', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/admins/admins')>()),
  removeAdmin: vi.fn(),
}))

let wrapper: VueWrapper | undefined
let pinia: Pinia

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  pinia = createPinia()
  setActivePinia(pinia)
  vi.mocked(removeAdmin).mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.unstubAllGlobals()
})

describe('RemoveAdminModal', () => {
  it('revokes the access once, even when the confirmation arrives twice', async () => {
    let finish: () => void = () => undefined
    vi.mocked(removeAdmin).mockReturnValue(new Promise<void>((resolve) => (finish = resolve)))
    wrapper = mount(RemoveAdminModal, {
      props: { visible: true, admin: { username: 'a.miller' } },
      global: { plugins: [pinia, PiniaColada, i18n], stubs: { teleport: true } },
    })
    const modal = wrapper.findComponent(NeModal)

    modal.vm.$emit('primaryClick')
    modal.vm.$emit('primaryClick')
    await flushPromises()

    expect(removeAdmin).toHaveBeenCalledTimes(1)
    expect(removeAdmin).toHaveBeenCalledWith('a.miller')
    finish()
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})
