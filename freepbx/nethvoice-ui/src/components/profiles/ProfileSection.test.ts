//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import i18n from '@/i18n'
import ProfileSection from './ProfileSection.vue'

let wrapper: VueWrapper | undefined

const mountSection = (enabled: boolean) => {
  wrapper = mount(ProfileSection, {
    props: {
      sectionId: 'phonebook',
      title: 'Phonebook',
      modelValue: enabled,
      'onUpdate:modelValue': (value: boolean) => wrapper?.setProps({ modelValue: value }),
    },
    slots: { default: '<p>Permissions</p>' },
    global: { plugins: [i18n] },
  })
  return wrapper
}

const titleButton = () => wrapper!.get('#profile-section-title-phonebook')

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

describe('ProfileSection', () => {
  it('collapses the section when its switch is turned off', async () => {
    mountSection(true)
    await titleButton().trigger('click')
    expect(titleButton().attributes('aria-expanded')).toBe('true')

    await wrapper!.setProps({ modelValue: false })

    expect(titleButton().attributes('aria-expanded')).toBe('false')
    expect(wrapper!.get('#profile-section-phonebook').isVisible()).toBe(false)
  })

  it('keeps the section collapsed when its switch is turned on', async () => {
    mountSection(false)

    await wrapper!.setProps({ modelValue: true })

    expect(titleButton().attributes('aria-expanded')).toBe('false')
  })

  it('can still be expanded while the switch is off', async () => {
    mountSection(false)

    await titleButton().trigger('click')

    expect(titleButton().attributes('aria-expanded')).toBe('true')
  })
})
