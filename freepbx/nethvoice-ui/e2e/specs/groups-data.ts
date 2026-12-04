//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { REST_V2, v2, v2Users, type MockApi } from '../fixtures/mockApi'

const device = (id: number, type: string, extension: string, vendor = '', model = '') => ({
  id,
  user_id: id,
  mac: null,
  vendor: vendor || null,
  model: model || null,
  line: null,
  extension,
  type,
  registered: false,
})

const pbxUser = (
  id: number,
  username: string,
  displayname: string,
  extension: string,
  profile: number | null,
  devices: ReturnType<typeof device>[] = [],
) => ({
  id: String(id),
  username,
  displayname,
  default_extension: extension,
  email: '',
  profile,
  devices,
})

export const PBX_USERS = [
  pbxUser(2, 'a.miller', 'Anna Miller', '300', 3, [
    device(1, 'webrtc', '300'),
    device(2, 'mobile', '92300'),
    device(3, 'physical', '93300', 'Fanvil', 'fanvil-X4U'),
  ]),
  pbxUser(3, 'b.smith', 'Bob Smith', '301', 1, [device(4, 'webrtc', '301')]),
  pbxUser(4, 'c.rossi', 'Carla Rossi', '302', 3, [device(5, 'webrtc', '302')]),
  pbxUser(5, 'd.bianchi', 'Dario Bianchi', 'none', null),
]

export type MockGroup = { id: number; name: string; source?: 'nethvoice' | 'user_domain' }

export const GROUPS: MockGroup[] = [
  { id: 1, name: 'Support' },
  { id: 2, name: 'Sales' },
]

export const GROUP_MEMBERS: Record<string, number[]> = {
  '1': [4],
  '2': [2, 3],
}

export const mockGroupsApi = (mockApi: MockApi, groups = GROUPS, members = GROUP_MEMBERS) =>
  mockApi
    .on('GET', `${REST_V2}/users`, v2Users(PBX_USERS))
    .on('GET', `${REST_V2}/groups`, v2({ groups }))
    .on('GET', `${REST_V2}/groups/:id/members`, (request) =>
      v2({ user_ids: members[request.path.split('/').at(-2) ?? ''] ?? [] }),
    )
