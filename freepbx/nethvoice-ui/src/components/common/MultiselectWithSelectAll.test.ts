//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import type { NeMultiselectComboboxOption } from '@nethesis/vue-components'
import i18n, { loadLocaleMessages } from '@/i18n'
import MultiselectWithSelectAll from './MultiselectWithSelectAll.vue'

const OPTIONS: NeMultiselectComboboxOption[] = [
  { id: 'a', label: 'Alpha' },
  { id: 'b', label: 'Beta' },
  { id: 'c', label: 'Gamma' },
]

const LABELS = {
  noResultsLabel: 'No results',
  noOptionsLabel: 'No options',
  userInputLabel: 'User input',
  optionalLabel: 'Optional',
  limitedOptionsLabel: 'Limited',
}

let wrapper: VueWrapper | undefined

const mountField = (
  props: {
    options?: NeMultiselectComboboxOption[]
    modelValue?: NeMultiselectComboboxOption[]
    disabled?: boolean
  } = {},
) => {
  const updates: NeMultiselectComboboxOption[][] = []
  wrapper = mount(MultiselectWithSelectAll, {
    props: {
      options: OPTIONS,
      label: 'Users',
      modelValue: [],
      ...LABELS,
      ...props,
      'onUpdate:modelValue': (value: NeMultiselectComboboxOption[]) => {
        updates.push(value)
        void wrapper?.setProps({ modelValue: value })
      },
    },
    global: { plugins: [i18n] },
    attachTo: document.body,
  })
  return { field: wrapper, updates }
}

const toggleButtons = (field: VueWrapper) =>
  field.findAll('button').filter((button) => /tutto|all/.test(button.text()))

const toggle = (field: VueWrapper) => {
  const [button] = toggleButtons(field)

  if (!button) {
    throw new Error('Select all control not found')
  }
  return button
}

const ids = (options: NeMultiselectComboboxOption[] | undefined) =>
  (options ?? []).map((option) => option.id)

beforeAll(async () => {
  await loadLocaleMessages('en')
  await loadLocaleMessages('it')
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

describe('MultiselectWithSelectAll', () => {
  it('should select every option when nothing is selected', async () => {
    const { field, updates } = mountField()

    expect(toggle(field).text()).toBe('Select all Users')
    await toggle(field).trigger('click')

    expect(ids(updates.at(-1))).toEqual(['a', 'b', 'c'])
    expect(toggle(field).text()).toBe('Deselect all Users')
  })

  it('should keep the selected options and add the missing ones', async () => {
    const { field, updates } = mountField({ modelValue: [OPTIONS[1]] })

    await toggle(field).trigger('click')

    expect(ids(updates.at(-1))).toEqual(['b', 'a', 'c'])
  })

  it('should deselect every option when all are selected', async () => {
    const { field, updates } = mountField({ modelValue: [...OPTIONS] })

    expect(toggle(field).text()).toBe('Deselect all Users')
    await toggle(field).trigger('click')

    expect(ids(updates.at(-1))).toEqual([])
    expect(toggle(field).text()).toBe('Select all Users')
  })

  it('should skip disabled options and keep locked ones on deselect', async () => {
    const options = [...OPTIONS, { id: 'd', label: 'Delta', disabled: true }]
    const { field, updates } = mountField({ options, modelValue: [options[3]] })

    await toggle(field).trigger('click')
    expect(ids(updates.at(-1))).toEqual(['d', 'a', 'b', 'c'])
    expect(toggle(field).text()).toBe('Deselect all Users')

    await toggle(field).trigger('click')
    expect(ids(updates.at(-1))).toEqual(['d'])
  })

  it('should ignore disabled options when telling whether all are selected', async () => {
    const options = [...OPTIONS, { id: 'd', label: 'Delta', disabled: true }]
    const { field } = mountField({ options, modelValue: OPTIONS })

    expect(toggle(field).text()).toBe('Deselect all Users')
  })

  it('should hide the control when there is nothing to select', () => {
    const { field } = mountField({ options: [{ id: 'd', label: 'Delta', disabled: true }] })

    expect(toggleButtons(field)).toHaveLength(0)
  })

  it('should disable the control with the field', () => {
    const { field } = mountField({ disabled: true })

    expect(toggle(field).attributes('disabled')).toBeDefined()
  })

  it('should forward the focus to the combobox input', () => {
    const { field } = mountField()

    ;(field.vm as unknown as { focus(): void }).focus()

    expect(document.activeElement).toBe(field.get('input').element)
  })

  it('should show the Italian labels', async () => {
    i18n.global.locale.value = 'it'
    try {
      const { field } = mountField()

      expect(toggle(field).text()).toBe('Seleziona tutto Users')
      await toggle(field).trigger('click')
      expect(toggle(field).text()).toBe('Deseleziona tutto Users')
    } finally {
      i18n.global.locale.value = 'en'
    }
  })
})
