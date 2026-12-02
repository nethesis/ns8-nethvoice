//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { NeMultiselectComboboxOption } from '@nethesis/vue-components'
import { getGroupUsernames, type Group } from '@/lib/groups/groups'
import type { User } from '@/lib/users/users'

export type OptionGroup = {
  id: string
  label: string
  optionIds: string[]
}

export type GroupAddition = {
  selection: NeMultiselectComboboxOption[]
  added: number
  eligible: number
  skipped: number
}

export type GroupRemoval = {
  selection: NeMultiselectComboboxOption[]
  removed: number
}

const isLocked = (options: NeMultiselectComboboxOption[], id: string) =>
  options.some((option) => option.id === id && option.disabled)

export const addGroupOptions = (
  selection: NeMultiselectComboboxOption[],
  options: NeMultiselectComboboxOption[],
  group: OptionGroup,
): GroupAddition => {
  const members = options.filter(
    (option) => !option.disabled && group.optionIds.includes(option.id),
  )
  const missing = members.filter((option) => !selection.some((item) => item.id === option.id))

  return {
    selection: missing.length > 0 ? [...selection, ...missing] : selection,
    added: missing.length,
    eligible: members.length,
    skipped: group.optionIds.length - members.length,
  }
}

export const removeGroupOptions = (
  selection: NeMultiselectComboboxOption[],
  options: NeMultiselectComboboxOption[],
  group: OptionGroup,
): GroupRemoval => {
  const kept = selection.filter(
    (item) => !group.optionIds.includes(item.id) || isLocked(options, item.id),
  )
  return { selection: kept, removed: selection.length - kept.length }
}

export const groupsWithSelectedOptions = (
  groups: OptionGroup[],
  selection: NeMultiselectComboboxOption[],
  options: NeMultiselectComboboxOption[],
): OptionGroup[] =>
  groups.filter((group) => removeGroupOptions(selection, options, group).removed > 0)

export const buildUserOptionGroups = (groups: Group[], users: User[]): OptionGroup[] =>
  groups
    .map((group) => ({
      id: String(group.id),
      label: group.name,
      optionIds: getGroupUsernames(group, users),
    }))
    .filter((group) => group.optionIds.length > 0)
