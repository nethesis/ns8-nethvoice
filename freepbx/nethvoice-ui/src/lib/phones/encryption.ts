//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import * as v from 'valibot'
import { apiV2, unwrap } from '@/lib/api/v2'

export const PHONE_ENCRYPTION_KEY = 'phoneEncryption'

export type PhoneEncryption = Record<string, boolean>

const UsersResponseSchema = v.object({
  users: v.array(
    v.object({
      devices: v.array(
        v.object({
          extension: v.nullable(v.string()),
          srtp: v.nullable(v.boolean()),
        }),
      ),
    }),
  ),
})

export const parsePhoneEncryption = (raw: unknown): PhoneEncryption => {
  const encryption: PhoneEncryption = {}

  for (const user of v.parse(UsersResponseSchema, raw).users) {
    for (const device of user.devices) {
      if (device.extension !== null) {
        encryption[device.extension] = device.srtp === true
      }
    }
  }
  return encryption
}

export const getPhoneEncryption = async (): Promise<PhoneEncryption> =>
  parsePhoneEncryption(unwrap(await apiV2.GET('/users')))
