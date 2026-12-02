//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest'
import type { NeMultiselectComboboxOption } from '@nethesis/vue-components'
import {
  addGroupOptions,
  buildUserOptionGroups,
  groupsWithSelectedOptions,
  removeGroupOptions,
  type OptionGroup,
} from './groupSelection'
import type { Group } from '@/lib/groups/groups'
import type { User } from '@/lib/users/users'

const option = (id: string, disabled = false): NeMultiselectComboboxOption => ({
  id,
  label: id,
  ...(disabled ? { disabled } : {}),
})

const OPTIONS = [option('a'), option('b'), option('c'), option('d')]

const group = (id: string, optionIds: string[]): OptionGroup => ({ id, label: id, optionIds })

const ids = (options: NeMultiselectComboboxOption[]) => options.map((item) => item.id)

const user = (id: number, username: string, mainExtension = ''): User => ({
  id,
  username,
  displayName: username,
  mainExtension,
  profileId: 1,
  email: '',
  devices: [],
})

describe('addGroupOptions', () => {
  it('should append the members of the group in the order of the options', () => {
    const result = addGroupOptions([], OPTIONS, group('sales', ['c', 'a']))

    expect(ids(result.selection)).toEqual(['a', 'c'])
    expect(result).toMatchObject({ added: 2, eligible: 2, skipped: 0 })
  })

  it('should keep the selected options and add only the missing members', () => {
    const selected = [OPTIONS[3]!, OPTIONS[0]!]
    const result = addGroupOptions(selected, OPTIONS, group('sales', ['a', 'b']))

    expect(ids(result.selection)).toEqual(['d', 'a', 'b'])
    expect(result.selection[0]).toBe(selected[0])
    expect(result).toMatchObject({ added: 1, eligible: 2, skipped: 0 })
  })

  it('should skip the members that are not options of the field', () => {
    const result = addGroupOptions([], OPTIONS, group('support', ['b', 'x', 'y']))

    expect(ids(result.selection)).toEqual(['b'])
    expect(result).toMatchObject({ added: 1, eligible: 1, skipped: 2 })
  })

  it('should skip the members whose option is disabled', () => {
    const options = [...OPTIONS, option('e', true)]
    const result = addGroupOptions([], options, group('support', ['a', 'e']))

    expect(ids(result.selection)).toEqual(['a'])
    expect(result).toMatchObject({ added: 1, eligible: 1, skipped: 1 })
  })

  it('should add nothing when every member is already selected', () => {
    const selected = [OPTIONS[0]!, OPTIONS[1]!]
    const result = addGroupOptions(selected, OPTIONS, group('sales', ['b', 'a']))

    expect(result.selection).toBe(selected)
    expect(result).toMatchObject({ added: 0, eligible: 2, skipped: 0 })
  })

  it('should add nothing when no member is an option of the field', () => {
    const result = addGroupOptions([], OPTIONS, group('support', ['x']))

    expect(result.selection).toEqual([])
    expect(result).toMatchObject({ added: 0, eligible: 0, skipped: 1 })
  })
})

describe('removeGroupOptions', () => {
  it('should remove the selected members and keep the other options', () => {
    const result = removeGroupOptions(OPTIONS, OPTIONS, group('sales', ['a', 'c', 'x']))

    expect(ids(result.selection)).toEqual(['b', 'd'])
    expect(result.removed).toBe(2)
  })

  it('should keep the members whose option is disabled', () => {
    const options = [...OPTIONS, option('e', true)]
    const result = removeGroupOptions([options[4]!, OPTIONS[0]!], options, group('s', ['a', 'e']))

    expect(ids(result.selection)).toEqual(['e'])
    expect(result.removed).toBe(1)
  })
})

describe('groupsWithSelectedOptions', () => {
  it('should list only the groups with a selected member that can be removed', () => {
    const options = [...OPTIONS, option('e', true)]
    const groups = [group('sales', ['a']), group('support', ['b', 'e']), group('locked', ['e'])]

    expect(
      groupsWithSelectedOptions(groups, [OPTIONS[0]!, options[4]!], options).map((g) => g.id),
    ).toEqual(['sales'])
    expect(groupsWithSelectedOptions(groups, [], options)).toEqual([])
  })
})

describe('buildUserOptionGroups', () => {
  it('should map the members of each group to usernames and drop empty groups', () => {
    const users = [user(1, 'b.lee', '301'), user(2, 'a.miller', '300'), user(3, 'c.davis')]
    const groups: Group[] = [
      { id: 4, name: 'Sales', userIds: [1, 2, 99] },
      { id: 5, name: 'Empty', userIds: [] },
      { id: 6, name: 'Removed', userIds: [99] },
      { id: 7, name: 'Support', userIds: [3] },
    ]

    expect(buildUserOptionGroups(groups, users)).toEqual([
      { id: '4', label: 'Sales', optionIds: ['a.miller', 'b.lee'] },
      { id: '7', label: 'Support', optionIds: ['c.davis'] },
    ])
  })
})

describe('large selections', () => {
  it('should handle thousands of users and dozens of groups quickly', () => {
    const users = Array.from({ length: 5000 }, (_, index) => user(index, `user${index}`))
    const groups: Group[] = Array.from({ length: 50 }, (_, index) => ({
      id: index,
      name: `Group ${index}`,
      userIds: users.filter((_, position) => position % 2 === index % 2).map((item) => item.id),
    }))
    const options = users.map((item, index) => option(item.username, index % 100 === 0))
    const start = performance.now()

    const optionGroups = buildUserOptionGroups(groups, users)
    const selected = groupsWithSelectedOptions(optionGroups, options, options)
    const added = addGroupOptions([], options, optionGroups[0]!)
    const removed = removeGroupOptions(options, options, optionGroups[1]!)

    expect(performance.now() - start).toBeLessThan(3000)
    expect(selected).toHaveLength(50)
    expect(added).toMatchObject({ added: 2450, eligible: 2450, skipped: 50 })
    expect(removed.removed).toBe(2500)
  })
})
