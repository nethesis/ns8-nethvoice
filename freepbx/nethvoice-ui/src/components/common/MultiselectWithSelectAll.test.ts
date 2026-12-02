//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import type { NeMultiselectComboboxOption } from '@nethesis/vue-components'
import i18n, { loadLocaleMessages } from '@/i18n'
import MultiselectWithSelectAll from './MultiselectWithSelectAll.vue'
import type { OptionGroup } from '@/lib/users/groupSelection'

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
    readOnly?: boolean
    groups?: OptionGroup[]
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
  it('should show the selected options as disabled text without edit controls when read-only', () => {
    const { field } = mountField({
      modelValue: [OPTIONS[0], OPTIONS[2]],
      readOnly: true,
      groups: [{ id: 'support', label: 'Support', optionIds: ['a'] }],
    })
    const textarea = field.find('textarea')

    expect(textarea.element.value).toBe('Alpha, Gamma')
    expect(textarea.attributes('disabled')).toBeDefined()
    expect(field.find('label').text()).toContain('Users')
    expect(field.findAll('button')).toHaveLength(0)
  })

  it('should show None when nothing is selected and the field is read-only', () => {
    const { field } = mountField({ readOnly: true })

    expect(field.find('textarea').element.value).toBe('')
    expect(field.find('textarea').attributes('placeholder')).toBe('None')
  })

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

  describe('groups', () => {
    const GROUPS: OptionGroup[] = [
      { id: '1', label: 'Sales', optionIds: ['a', 'c'] },
      { id: '2', label: 'Support', optionIds: ['b', 'x', 'y'] },
      { id: '3', label: 'Outside', optionIds: ['z'] },
    ]

    const menuButton = (field: VueWrapper, name: string) => {
      const button = field.findAll('button').find((candidate) => candidate.text().startsWith(name))

      if (!button) {
        throw new Error(`${name} control not found`)
      }
      return button
    }

    const pick = async (field: VueWrapper, menu: string, group: string) => {
      await menuButton(field, menu).trigger('click')
      await flushPromises()
      const item = [...document.body.querySelectorAll('[role="menuitem"]')].find(
        (candidate) => candidate.textContent?.trim() === group,
      )

      if (!(item instanceof HTMLElement)) {
        throw new Error(`${group} menu item not found`)
      }
      item.click()
      await flushPromises()
    }

    const status = (field: VueWrapper) => field.get('[role="status"]').text()

    it('should not show the group controls without groups', () => {
      const { field } = mountField()

      expect(field.text()).not.toContain('Add group')
      expect(field.find('[role="status"]').exists()).toBe(false)
    })

    it('should name the field in the accessible name of the group menus', () => {
      const { field } = mountField({ groups: GROUPS, modelValue: [OPTIONS[0]] })

      expect(menuButton(field, 'Add group to Users').exists()).toBe(true)
      expect(menuButton(field, 'Remove group from Users').exists()).toBe(true)
    })

    it('should add the members of a group and keep the selected options', async () => {
      const { field, updates } = mountField({ groups: GROUPS, modelValue: [OPTIONS[1]] })

      await pick(field, 'Add group', 'Sales')

      expect(ids(updates.at(-1))).toEqual(['b', 'a', 'c'])
      expect(status(field)).toBe('2 users of Sales have been added.')
    })

    it('should say how many members are not listed', async () => {
      const { field, updates } = mountField({ groups: GROUPS })

      await pick(field, 'Add group', 'Support')

      expect(ids(updates.at(-1))).toEqual(['b'])
      expect(status(field)).toBe("1 user of Support has been added. 2 users aren't listed.")
    })

    it('should say when no member can be added', async () => {
      const { field, updates } = mountField({ groups: GROUPS })

      await pick(field, 'Add group', 'Outside')

      expect(updates).toHaveLength(0)
      expect(status(field)).toBe("No user of Outside has been added. 1 user isn't listed.")
    })

    it('should say when the members are already selected', async () => {
      const { field } = mountField({ groups: GROUPS, modelValue: [OPTIONS[0], OPTIONS[2]] })

      await pick(field, 'Add group', 'Sales')

      expect(status(field)).toBe('The users of Sales are already selected.')
    })

    it('should remove the members of a group and list only groups with selected members', async () => {
      const { field, updates } = mountField({ groups: GROUPS, modelValue: [...OPTIONS] })

      await menuButton(field, 'Remove group').trigger('click')
      await flushPromises()
      expect(
        [...document.body.querySelectorAll('[role="menuitem"]')].map((item) =>
          item.textContent?.trim(),
        ),
      ).toEqual(['Sales', 'Support'])
      await menuButton(field, 'Remove group').trigger('click')
      await flushPromises()

      await pick(field, 'Remove group', 'Sales')

      expect(ids(updates.at(-1))).toEqual(['b'])
      expect(status(field)).toBe('2 users of Sales have been removed.')
    })

    it('should hide the result once the selection changes in another way', async () => {
      const { field } = mountField({ groups: GROUPS })

      await pick(field, 'Add group', 'Sales')
      expect(status(field)).not.toBe('')
      await toggle(field).trigger('click')

      expect(status(field)).toBe('')
    })

    it('should move the focus to Add group when no group is left to remove', async () => {
      const { field } = mountField({ groups: GROUPS, modelValue: [OPTIONS[0]] })

      await pick(field, 'Remove group', 'Sales')
      await flushPromises()

      expect(field.text()).not.toContain('Remove group')
      expect(document.activeElement).toBe(menuButton(field, 'Add group').element)
    })

    it('should show the Italian group texts', async () => {
      i18n.global.locale.value = 'it'
      try {
        const { field } = mountField({ groups: GROUPS })

        await pick(field, 'Aggiungi gruppo', 'Support')

        expect(menuButton(field, 'Aggiungi gruppo a Users').exists()).toBe(true)
        expect(status(field)).toBe(
          '1 utente di Support è stato aggiunto. 2 utenti non sono elencati.',
        )
      } finally {
        i18n.global.locale.value = 'en'
      }
    })
  })
})
