//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { apiV2, unwrap } from '@/lib/api/v2'
import { compareNatural } from '@/lib/common'

export const FXS_USERS_KEY = 'fxsUsers'

const UsersResponseSchema = v.array(
  v.object({
    username: v.string(),
    display_name: v.nullish(v.string(), ''),
    main_extension: v.nullish(v.string(), ''),
  }),
)

export type FxsUser = {
  extension: string
  label: string
  description: string
}

export const parseFxsUsers = (raw: unknown): FxsUser[] =>
  v
    .parse(UsersResponseSchema, raw)
    .filter((user) => user.main_extension)
    .map((user) => ({
      extension: user.main_extension ?? '',
      label: `${user.username} (${user.main_extension})`,
      description:
        (user.display_name ?? '').trim() === user.username ? '' : (user.display_name ?? '').trim(),
    }))
    .sort((a, b) => compareNatural(a.label, b.label))

export const getFxsUsers = async (): Promise<FxsUser[]> =>
  parseFxsUsers(
    unwrap(await apiV2.GET('/users', { params: { query: { configured: 'true' } } })).users,
  )

export const getFxsUserOptions = (users: FxsUser[], assignedExtensions: string[]): FxsUser[] => [
  ...users,
  ...assignedExtensions
    .filter(
      (extension, index) =>
        extension !== '' &&
        assignedExtensions.indexOf(extension) === index &&
        !users.some((user) => user.extension === extension),
    )
    .map((extension) => ({ extension, label: extension, description: '' })),
]
