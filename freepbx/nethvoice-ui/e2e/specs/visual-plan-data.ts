//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Locator } from '@playwright/test'

const queue = (id: string, name: string, destination = '') => ({
  id,
  name,
  static_members: [
    { extension: '201', penalty: 0 },
    { extension: '202', penalty: 1 },
  ],
  dynamic_members: ['203'],
  strategy: 'ringall',
  agent_timeout: 15,
  max_wait: 300,
  destination,
  ringing: 'moh',
  cid_prefix: '',
  join_announcement: null,
  position_announcement: true,
  announce_frequency: 60,
  breakout_ivr: null,
  music_on_hold: 'inherit',
})

export const EMPTY_VISUAL_PLAN = {
  inbound_routes: [],
  extensions: [],
  conferences: [],
  ring_groups: [],
  queues: [],
  ivrs: [],
  cqrs: [],
  announcements: [],
  time_conditions: [],
  time_groups: [],
  call_flow_controls: [],
  available_call_flow_codes: ['1', '2', '3'],
  set_caller_ids: [],
  direct_dids: [],
  queue_exits: [],
  queue_options: [],
  queue_priorities: [],
  recordings: [],
  music_on_hold: ['default'],
  destinations: [],
  unavailable: [],
}

export const VISUAL_PLAN = {
  ...EMPTY_VISUAL_PLAN,
  inbound_routes: [
    {
      extension: '0000000000',
      cidnum: '',
      description: 'Main number',
      alertinfo: '',
      grppre: '',
      destination: 'timeconditions,1,1',
    },
    {
      extension: '123',
      cidnum: '345',
      description: 'Test',
      alertinfo: '',
      grppre: '',
      destination: 'ext-queues,401,1',
    },
  ],
  extensions: [
    { extension: '201', name: 'Alice Fox', voicemail: true },
    { extension: '202', name: 'Bob Lee', voicemail: false },
    { extension: '203', name: 'Carol Wu', voicemail: true },
  ],
  time_conditions: [
    {
      id: 1,
      name: 'Office hours',
      time_group: 1,
      true_destination: 'ivr-4,s,1',
      false_destination: 'app-announcement-2,s,1',
    },
  ],
  time_groups: [{ id: 1, description: 'Weekdays 9-18', times: ['09:00-18:00|mon-fri|*|*'] }],
  ivrs: [
    {
      id: 4,
      name: 'Main menu',
      description: 'Sales or support',
      announcement: 3,
      direct_dial: true,
      invalid_destination: 'app-blackhole,hangup,1',
      timeout_destination: '',
      entries: [
        { selection: '1', destination: 'ext-queues,401,1' },
        { selection: '2', destination: 'ext-group,600,1' },
      ],
    },
  ],
  queues: [queue('401', 'Sales', 'ext-local,vmu201,1')],
  ring_groups: [
    {
      id: '600',
      description: 'Support',
      members: ['201', '203'],
      strategy: 'ringall',
      ring_time: 20,
      destination: '',
    },
  ],
  announcements: [
    { id: 2, description: 'Closed', recording: 3, destination: 'app-blackhole,hangup,1' },
  ],
  recordings: [
    { id: 3, name: 'welcome', description: 'Welcome message' },
    { id: 5, name: 'closed', description: 'Office closed' },
  ],
}

export const nodesOutside = (canvas: Locator): Promise<string[]> =>
  canvas.evaluate((element) => {
    const bounds = element.getBoundingClientRect()
    return Array.from(element.querySelectorAll('.vue-flow__node'))
      .filter((node) => {
        const box = node.getBoundingClientRect()
        return (
          box.left < bounds.left ||
          box.top < bounds.top ||
          box.right > bounds.right ||
          box.bottom > bounds.bottom
        )
      })
      .map((node) => node.textContent ?? '')
  })
