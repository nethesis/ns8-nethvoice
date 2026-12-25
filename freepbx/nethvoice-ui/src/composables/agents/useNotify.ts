//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { useNotificationsStore } from '@/stores/notifications'

export function useAgentsNotify() {
  const notificationsStore = useNotificationsStore()

  return (title: string, description = '', kind: 'success' | 'error' | 'info' = 'success') =>
    notificationsStore.createNotification({ kind, title, description })
}
