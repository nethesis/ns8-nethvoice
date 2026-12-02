//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import type { Agent } from '@/lib/agents/types'

export function agentStatus(agent: Agent): string {
  if (agent.sync_status === 'error') return 'error'
  if (agent.agent_type === 'cleverai') return agent.routable ? 'ready' : 'pending'
  if (!agent.workflow_version) return 'draft'
  if (agent.agent_type === 'consultation')
    return agent.enabled && agent.sync_status === 'synced' ? 'published' : 'pending'
  if (!agent.routable) return 'pending'
  return agent.draft_version && agent.draft_version !== agent.workflow_version
    ? 'modified'
    : 'published'
}
