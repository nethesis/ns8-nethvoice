// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

// The sort chosen in the "Last calls" panel during this session, kept in the
// lastCalls store model so that both mounts of the panel (side column and
// drawer) show and request the same one.
export interface LastCallsSortChoice {
  username: string
  sort: string
}

export const DEFAULT_LAST_CALLS_SORT = 'time_desc'

/**
 * The sort of the "Last calls" panel of a user: the one chosen in this session,
 * otherwise the one saved in the preferences (lastUserCallsSort), otherwise the
 * newest first. A choice made by another user of the same browser is ignored.
 */
export function getLastCallsSort(
  choice: LastCallsSortChoice | null,
  username: string,
  savedSort?: string,
): string {
  if (choice && choice.username === username && choice.sort) {
    return choice.sort
  }
  return savedSort || DEFAULT_LAST_CALLS_SORT
}
