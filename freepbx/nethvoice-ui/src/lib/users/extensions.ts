//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { getApiErrorType, getFieldErrors, isApiError, isValidationError } from '@/lib/api/errors'
import { apiV2, unwrap } from '@/lib/api/v2'
import { compareNatural } from '@/lib/common'
import { hasMainExtension, type User } from '@/lib/users/users'

export const USER_LIMITS_KEY = 'userLimits'

export type UserLimits = {
  configured: number
  limit: number | null
  configurable: number | null
}

export type ExtensionIssue = 'invalid' | 'duplicate' | 'required'

export const EXTENSION_ISSUE_MESSAGES: Record<ExtensionIssue, string> = {
  invalid: 'users.extension_invalid',
  duplicate: 'users.extension_already_assigned',
  required: 'users.extension_required_to_keep',
}

export type ExtensionStep = {
  user: User
  extension: string
}

export type ExtensionErrorKind =
  'in_use' | 'users_limit' | 'not_instance_user' | 'user_not_found' | 'unknown'

const LimitSchema = v.pipe(
  v.union([v.number(), v.boolean(), v.null()]),
  v.transform((value) => (typeof value === 'number' ? value : null)),
)

const UserLimitsSchema = v.object({
  configured: v.number(),
  limit: LimitSchema,
  configurable: LimitSchema,
})

export const parseUserLimits = (raw: unknown): UserLimits => v.parse(UserLimitsSchema, raw)

export const getUserLimits = async (): Promise<UserLimits> =>
  parseUserLimits(unwrap(await apiV2.GET('/license/user-limits')))

export const postMainExtension = async (username: string, extension: string): Promise<void> => {
  const params = { path: { username } }

  if (extension === '') {
    await apiV2.DELETE('/users/{username}/main-extension', { params })
    return
  }
  await apiV2.PUT('/users/{username}/main-extension', { params, body: { extension } })
}

export type ReassignResult = {
  keyLabelsUpdated: number
  keyLabelsIncomplete: boolean
}

const ReassignResultSchema = v.object({
  key_labels_updated: v.fallback(v.pipe(v.number(), v.integer(), v.minValue(0)), 0),
  key_labels_incomplete: v.fallback(v.boolean(), false),
})

export const parseReassignResult = (raw: unknown): ReassignResult => {
  const result = v.safeParse(ReassignResultSchema, raw)

  return result.success
    ? {
        keyLabelsUpdated: result.output.key_labels_updated,
        keyLabelsIncomplete: result.output.key_labels_incomplete,
      }
    : { keyLabelsUpdated: 0, keyLabelsIncomplete: false }
}

export const reassignMainExtension = async (
  extension: string,
  username: string,
): Promise<ReassignResult> => {
  const result = await apiV2.PUT('/main-extensions/{extension}/owner', {
    params: { path: { extension } },
    body: { username },
  })
  return parseReassignResult(unwrap(result))
}

export const getReassignTargets = (users: User[], owner: User): User[] =>
  users
    .filter((user) => user.username !== owner.username && !hasMainExtension(user))
    .sort((a, b) => compareNatural(a.displayName, b.displayName))

export const isValidExtension = (extension: string): boolean => /^[0-9]{2,6}$/.test(extension)

export const isExtensionNumber = (extension: string): boolean => /^[0-9]+$/.test(extension)

export const isRemovingExtension = (saved: string, draft: string): boolean =>
  saved !== '' && draft.trim() === ''

export const isChangingExtension = (saved: string, draft: string): boolean =>
  saved !== '' && draft.trim() !== '' && draft.trim() !== saved

export const validateExtensionDrafts = (
  drafts: Record<string, string>,
  savedExtensions: Record<string, string> = {},
): Record<string, ExtensionIssue> => {
  const issues: Record<string, ExtensionIssue> = {}
  const owners = new Map<string, string[]>()

  for (const [username, draft] of Object.entries(drafts)) {
    const extension = draft.trim()

    if (extension === '') {
      if (isRemovingExtension(savedExtensions[username] ?? '', extension)) {
        issues[username] = 'required'
      }
      continue
    }

    if (extension !== savedExtensions[username] && !isValidExtension(extension)) {
      issues[username] = 'invalid'
      continue
    }
    owners.set(extension, [...(owners.get(extension) ?? []), username])
  }

  for (const usernames of owners.values()) {
    if (usernames.length > 1) {
      for (const username of usernames.slice(1)) {
        issues[username] = 'duplicate'
      }
    }
  }
  return issues
}

export const countConfiguredDrafts = (drafts: Record<string, string>): number => {
  const issues = validateExtensionDrafts(drafts)

  return Object.entries(drafts).filter(
    ([username, draft]) => draft.trim() !== '' && !issues[username],
  ).length
}

export const planExtensionSteps = (
  users: User[],
  drafts: Record<string, string>,
): ExtensionStep[] => {
  const current = new Map(users.map((user) => [user.username, user.mainExtension]))
  const pending = users
    .map((user) => ({ user, extension: (drafts[user.username] ?? user.mainExtension).trim() }))
    .filter(({ user, extension }) => extension !== user.mainExtension)
  const steps: ExtensionStep[] = []

  const isHeldByAnotherUser = (step: ExtensionStep) =>
    [...current.entries()].some(
      ([username, extension]) => username !== step.user.username && extension === step.extension,
    )

  while (pending.length > 0) {
    const index = pending.findIndex((step) => step.extension === '' || !isHeldByAnotherUser(step))

    if (index >= 0) {
      const [step] = pending.splice(index, 1)
      steps.push(step)
      current.set(step.user.username, step.extension)
      continue
    }
    const blocked = pending[0]

    if (current.get(blocked.user.username) === '') {
      pending.shift()
      steps.push(blocked)
      current.set(blocked.user.username, blocked.extension)
      continue
    }
    steps.push({ user: blocked.user, extension: '' })
    current.set(blocked.user.username, '')
  }
  return steps
}

export const getExtensionErrorKind = (error: unknown): ExtensionErrorKind => {
  if (!isApiError(error)) {
    return 'unknown'
  }

  if (isValidationError(error)) {
    const issue = getFieldErrors(error).extension
    return issue === undefined || issue === 'in_use' ? 'in_use' : 'unknown'
  }

  if (getApiErrorType(error) === 'users_limit') {
    return 'users_limit'
  }

  switch (error.status) {
    case 403:
      return getApiErrorType(error) === 'not_instance_user' ? 'not_instance_user' : 'users_limit'
    case 404:
      return 'user_not_found'
    default:
      return 'unknown'
  }
}
