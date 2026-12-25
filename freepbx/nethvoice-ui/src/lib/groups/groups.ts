//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { getFieldErrors, getServerMessage, isApiError } from '@/lib/api/errors'
import { apiV2, unwrap } from '@/lib/api/v2'
import { compareNatural, matchesText } from '@/lib/common'
import type { User } from '@/lib/users/users'

export const GROUPS_KEY = 'ctiGroups'

export const GROUP_NAME_MAX_LENGTH = 65

export const MAX_GROUP_USERS_SHOWN = 8

export const NumericIdSchema = v.pipe(
  v.union([v.number(), v.pipe(v.string(), v.regex(/^\d+$/))]),
  v.transform(Number),
  v.integer(),
)

export const GROUP_SOURCES = ['nethvoice', 'user_domain'] as const

export type GroupSource = (typeof GROUP_SOURCES)[number]

const GroupsResponseSchema = v.array(
  v.object({
    id: NumericIdSchema,
    name: v.string(),
    source: v.optional(v.picklist(GROUP_SOURCES), 'nethvoice'),
  }),
)

const GroupMembersResponseSchema = v.object({ user_ids: v.array(NumericIdSchema) })

const AllGroupMembersResponseSchema = v.array(
  v.object({ group_id: NumericIdSchema, user_ids: v.array(NumericIdSchema) }),
)

export type Group = {
  id: number
  name: string
  source?: GroupSource
  userIds: number[]
}

export type GroupForm = {
  name: string
  userIds: number[]
}

export type GroupMembersChange = {
  added: number[]
  removed: number[]
}

export const groupPermissionName = (name: string): string =>
  `grp_${name.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()}`

export const parseGroups = (raw: unknown): Omit<Group, 'userIds'>[] =>
  v.parse(GroupsResponseSchema, raw)

export const parseGroupUserIds = (raw: unknown): number[] =>
  v.parse(GroupMembersResponseSchema, raw).user_ids

export const parseAllGroupMembers = (raw: unknown): Map<number, number[]> =>
  new Map(
    v.parse(AllGroupMembersResponseSchema, raw).map((entry) => [entry.group_id, entry.user_ids]),
  )

export const buildGroupFormSchema = (otherGroupNames: string[]) =>
  v.object({
    name: v.pipe(
      v.string(),
      v.trim(),
      v.nonEmpty('groups.name_required'),
      v.maxLength(GROUP_NAME_MAX_LENGTH, 'groups.name_too_long'),
      v.check((name) => !name.includes(','), 'groups.name_cannot_contain_commas'),
      v.check((name) => groupPermissionName(name) !== 'grp_', 'groups.name_needs_letter_or_digit'),
      v.check(
        (name) =>
          !otherGroupNames.some((other) => other.trim().toLowerCase() === name.toLowerCase()),
        'groups.name_already_exists',
      ),
      v.check(
        (name) =>
          !otherGroupNames.some(
            (other) => groupPermissionName(other) === groupPermissionName(name),
          ),
        'groups.name_too_similar',
      ),
    ),
    userIds: v.array(v.number()),
  })

const GROUP_NAME_SERVER_ISSUES: [RegExp, string][] = [
  [/^Enter the group name$/i, 'groups.name_required'],
  [/^The group name must be at most \d+ characters$/i, 'groups.name_too_long'],
  [/^The group name cannot contain commas$/i, 'groups.name_cannot_contain_commas'],
  [/^The group name must contain a letter or a digit$/i, 'groups.name_needs_letter_or_digit'],
  [/^A group with this name already exists$/i, 'groups.name_already_exists'],
  [/^A group with a similar name already exists$/i, 'groups.name_too_similar'],
]

const GROUP_NAME_FIELD_ISSUES: Record<string, string> = {
  required: 'groups.name_required',
  too_long: 'groups.name_too_long',
  invalid_format: 'groups.name_cannot_contain_commas',
  already_exists: 'groups.name_already_exists',
  too_similar: 'groups.name_too_similar',
}

const SHARING_TOO_LONG_REGEX = /^The sharing of .+ would be longer than \d+ characters$/i

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readSharingErrors = (body: Record<string, unknown>): unknown[] => {
  if (Array.isArray(body.errors)) {
    return body.errors
  }
  const details = isRecord(body.data) ? body.data.details : undefined
  return Array.isArray(details) ? details : []
}

export const getGroupNameIssue = (error: unknown): string | null => {
  if (!isApiError(error) || !isRecord(error.body)) {
    return null
  }
  const body = error.body
  const errors = readSharingErrors(body)

  if (
    error.status === 409 &&
    errors.length > 0 &&
    errors.every((item) => typeof item === 'string' && SHARING_TOO_LONG_REGEX.test(item))
  ) {
    return 'groups.name_makes_sharing_too_long'
  }
  const nameIssue = getFieldErrors(error).name
  const texts = [nameIssue, getServerMessage(body) || undefined]

  for (const text of texts) {
    if (text === undefined) {
      continue
    }
    const issue =
      GROUP_NAME_SERVER_ISSUES.find(([pattern]) => pattern.test(text))?.[1] ??
      GROUP_NAME_FIELD_ISSUES[text]

    if (issue) {
      return issue
    }
  }
  return null
}

export const diffGroupMembers = (current: number[], next: number[]): GroupMembersChange => ({
  added: next.filter((userId) => !current.includes(userId)),
  removed: current.filter((userId) => !next.includes(userId)),
})

export const getGroupUsernames = (group: Group, users: User[]): string[] => {
  const userIds = new Set(group.userIds)
  return users
    .filter((user) => userIds.has(user.id))
    .map((user) => user.username)
    .sort(compareNatural)
}

export const isUserDomainGroup = (group: Pick<Group, 'source'>): boolean =>
  group.source === 'user_domain'

export const filterGroups = (groups: Group[], users: User[], textFilter: string): Group[] =>
  groups.filter((group) =>
    matchesText(
      textFilter,
      group.name,
      ...users
        .filter((user) => group.userIds.includes(user.id))
        .flatMap((user) => [user.username, user.displayName]),
    ),
  )

export const getGroups = async (): Promise<Group[]> => {
  const [listed, allMembers] = await Promise.all([
    apiV2.GET('/groups'),
    apiV2.GET('/groups/members'),
  ])
  const groups = parseGroups(unwrap(listed).groups)
  const members = parseAllGroupMembers(unwrap(allMembers).members)

  return groups
    .map((group) => ({ ...group, userIds: members.get(group.id) ?? [] }))
    .sort((a, b) => compareNatural(a.name, b.name))
}

export const postUserGroups = async (username: string, groupIds: number[]): Promise<void> => {
  await apiV2.PUT('/users/{username}/groups', {
    params: { path: { username } },
    body: { group_ids: groupIds },
  })
}

export const postGroup = async (name: string): Promise<number> =>
  v.parse(NumericIdSchema, unwrap(await apiV2.POST('/groups', { body: { name } })).id)

export const putGroupName = async (groupId: number, name: string): Promise<void> => {
  await apiV2.PUT('/groups/{id}', { params: { path: { id: groupId } }, body: { name } })
}

export const deleteGroup = async (groupId: number): Promise<void> => {
  await apiV2.DELETE('/groups/{id}', { params: { path: { id: groupId } } })
}

export const saveGroupMembers = async (
  groupId: number,
  currentUserIds: number[],
  nextUserIds: number[],
): Promise<void> => {
  const { added, removed } = diffGroupMembers(currentUserIds, nextUserIds)

  if (added.length === 0 && removed.length === 0) {
    return
  }
  await apiV2.PUT('/groups/{id}/members', {
    params: { path: { id: groupId } },
    body: { user_ids: nextUserIds },
  })
}

export class GroupMembersError extends Error {
  readonly groupId: number
  readonly cause: unknown

  constructor(groupId: number, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause))
    this.name = 'GroupMembersError'
    this.groupId = groupId
    this.cause = cause
  }
}

export const createGroup = async (group: GroupForm): Promise<number> => {
  const groupId = await postGroup(group.name)

  try {
    await saveGroupMembers(groupId, [], group.userIds)
  } catch (error) {
    throw new GroupMembersError(groupId, error)
  }
  return groupId
}

export const updateGroup = async (group: Group, form: GroupForm): Promise<void> => {
  if (form.name !== group.name) {
    await putGroupName(group.id, form.name)
  }
  await saveGroupMembers(group.id, group.userIds, form.userIds)
}
