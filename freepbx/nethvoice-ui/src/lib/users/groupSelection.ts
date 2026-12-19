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

const lockedIds = (options: NeMultiselectComboboxOption[]) =>
  new Set(options.filter((option) => option.disabled).map((option) => option.id))

export const addGroupOptions = (
  selection: NeMultiselectComboboxOption[],
  options: NeMultiselectComboboxOption[],
  group: OptionGroup,
): GroupAddition => {
  const groupIds = new Set(group.optionIds)
  const selectedIds = new Set(selection.map((item) => item.id))
  const members = options.filter((option) => !option.disabled && groupIds.has(option.id))
  const missing = members.filter((option) => !selectedIds.has(option.id))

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
  const groupIds = new Set(group.optionIds)
  const locked = lockedIds(options)
  const kept = selection.filter((item) => !groupIds.has(item.id) || locked.has(item.id))
  return { selection: kept, removed: selection.length - kept.length }
}

export const groupsWithSelectedOptions = (
  groups: OptionGroup[],
  selection: NeMultiselectComboboxOption[],
  options: NeMultiselectComboboxOption[],
): OptionGroup[] => {
  const locked = lockedIds(options)
  const removable = new Set(selection.filter((item) => !locked.has(item.id)).map((item) => item.id))
  return groups.filter((group) => group.optionIds.some((id) => removable.has(id)))
}

export const buildUserOptionGroups = (groups: Group[], users: User[]): OptionGroup[] =>
  groups
    .map((group) => ({
      id: String(group.id),
      label: group.name,
      optionIds: getGroupUsernames(group, users),
    }))
    .filter((group) => group.optionIds.length > 0)
