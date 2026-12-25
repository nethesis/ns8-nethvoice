//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import i18n, { loadLocaleMessages } from '@/i18n'
import DeleteObjectModal from './DeleteObjectModal.vue'

const NeModalStub = {
  emits: ['show', 'close', 'primaryClick'],
  template: `<div>
    <slot />
    <button data-test="primary" @click="$emit('primaryClick')" />
    <button data-test="show" @click="$emit('show')" />
  </div>`,
}

let wrapper: VueWrapper | undefined

const mountModal = (props: { confirmationInput?: string; visible?: boolean } = {}) => {
  wrapper = mount(DeleteObjectModal, {
    props: {
      visible: true,
      title: 'Delete user',
      primaryLabel: 'Delete',
      deleting: false,
      confirmationMessage: 'User a.miller will be permanently deleted.',
      ...props,
    },
    global: { plugins: [i18n], stubs: { NeModal: NeModalStub } },
    attachTo: document.body,
  })
  return wrapper
}

beforeAll(async () => {
  await loadLocaleMessages('en')
  await loadLocaleMessages('it')
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

describe('DeleteObjectModal', () => {
  it('confirms at once without a confirmation input', async () => {
    const modal = mountModal()

    expect(modal.find('input').exists()).toBe(false)
    await modal.find('[data-test="primary"]').trigger('click')

    expect(modal.emitted('primaryClick')).toHaveLength(1)
  })

  it('asks to type the name before confirming', async () => {
    const modal = mountModal({ confirmationInput: 'a.miller' })

    expect(modal.find('label').text()).toBe("Type 'a.miller' to confirm")
    await modal.find('[data-test="primary"]').trigger('click')
    expect(modal.emitted('primaryClick')).toBeUndefined()
    expect(modal.text()).toContain("Enter 'a.miller' to confirm")

    await modal.find('input').setValue('A.Miller')
    await modal.find('[data-test="primary"]').trigger('click')
    expect(modal.emitted('primaryClick')).toBeUndefined()

    await modal.find('input').setValue(' a.miller ')
    await modal.find('[data-test="primary"]').trigger('click')
    expect(modal.emitted('primaryClick')).toHaveLength(1)
  })

  it('moves the focus to the confirmation input when the modal shows', async () => {
    const modal = mountModal({ confirmationInput: 'a.miller' })

    await modal.find('[data-test="show"]').trigger('click')
    await flushPromises()

    expect(document.activeElement).toBe(modal.find('input').element)
  })

  it('empties the confirmation input when the modal opens again', async () => {
    const modal = mountModal({ confirmationInput: 'a.miller' })
    await modal.find('input').setValue('a.miller')

    await modal.setProps({ visible: false })
    await modal.setProps({ visible: true })

    expect((modal.find('input').element as HTMLInputElement).value).toBe('')
  })
})
