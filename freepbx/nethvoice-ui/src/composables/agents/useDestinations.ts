//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { useQuery } from '@pinia/colada'
import { request } from '@/lib/agents/api'
import type { DestinationList } from '@/lib/agents/types'
import { AGENT_DESTINATIONS_KEY, AGENTS_STALE_TIME } from '@/queries/agents/agents'
import { useLoginStore } from '@/stores/login'

export type Destination = { id: string; name: string; number: string }

const PAGE_SIZE = 100

async function inventory(type: string, signal?: AbortSignal): Promise<Destination[]> {
  const items: Destination[] = []
  let page: number | null = 1

  while (page !== null) {
    const { destinations, pagination }: DestinationList = await request(
      'GET',
      '/destinations',
      undefined,
      { query: '', page, page_size: PAGE_SIZE, type },
      signal,
    )

    for (const row of destinations) {
      if (row.available) {
        items.push({ id: row.id, name: row.name, number: row.id.split(':')[1] ?? '' })
      }
    }
    page = pagination.has_next ? pagination.page + 1 : null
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
