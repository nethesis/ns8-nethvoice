//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { beforeAll, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import i18n, { loadLocaleMessages } from '@/i18n'
import ReadOnlyListField from './ReadOnlyListField.vue'

describe('ReadOnlyListField', () => {
  beforeAll(async () => {
    await loadLocaleMessages('en')
  })

  it('should show every value in a readonly field tall enough for all of them', () => {
    const values = Array.from({ length: 40 }, (_, index) => `Long user name ${index}`)
    const field = mount(ReadOnlyListField, {
      props: { values, label: 'Users' },
      global: { plugins: [i18n] },
    })
    const textarea = field.find('textarea')

    expect(textarea.element.value).toBe(values.join(', '))
    expect(textarea.attributes('readonly')).toBeDefined()
    expect(textarea.attributes('disabled')).toBeUndefined()
    expect(Number(textarea.attributes('rows'))).toBeGreaterThanOrEqual(
      Math.ceil(values.join(', ').length / 50),
    )
  })
})
