//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { useQuery } from '@pinia/colada'
import { request } from '@/lib/agents/api'
import type { DestinationPage } from '@/lib/agents/types'
import { AGENT_DESTINATIONS_KEY, AGENTS_STALE_TIME } from '@/queries/agents/agents'
import { useLoginStore } from '@/stores/login'

export type Destination = { id: string; name: string; number: string }

const PAGE_LIMIT = 100

async function inventory(type: string, signal?: AbortSignal): Promise<Destination[]> {
  const items: Destination[] = []
  let offset: number | null = 0

  while (offset !== null) {
    const { destinations: page }: { destinations: DestinationPage } = await request(
      'GET',
      '/destinations',
      undefined,
      { query: '', offset, limit: PAGE_LIMIT, type },
      signal,
    )

    for (const row of page.items) {
      if (row.available) {
        items.push({ id: row.id, name: row.name, number: row.id.split(':')[1] ?? '' })
      }
    }
    offset = page.next_offset ?? null
  }
  return items
}

export function useDestinations(type: 'extension' | 'queue') {
  const loginStore = useLoginStore()

  return useQuery({
    key: () => [...AGENT_DESTINATIONS_KEY, 'inventory', type],
    enabled: () => loginStore.isAuthenticated,
    query: ({ signal }) => inventory(type, signal),
    staleTime: AGENTS_STALE_TIME,
  })
}
