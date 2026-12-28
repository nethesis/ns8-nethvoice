// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

const CLAIM_MS = 60000

interface AlertQueueOptions {
  claim: (id: number) => Promise<boolean>
  delay: number
}

export const claimAlert = (id: number, locks: LockManager | undefined): Promise<boolean> =>
  new Promise((resolve) => {
    if (!locks) {
      resolve(true)
      return
    }
    locks
      .request(`notification-alert-${id}`, { ifAvailable: true }, async (lock) => {
        resolve(Boolean(lock))
        if (lock) {
          await new Promise((release) => setTimeout(release, CLAIM_MS))
        }
      })
      .catch(() => resolve(true))
  })

export const createAlertQueue = ({ claim, delay }: AlertQueueOptions) => {
  const ids = new Set<number>()
  const pending = new Map<number, ReturnType<typeof setTimeout> | undefined>()

  const showIfClaimed = async (id: number, show: () => void) => {
    const isClaimed = await claim(id)
    if (pending.delete(id) && isClaimed) {
      show()
    }
  }

  const cancel = (id: number) => {
    clearTimeout(pending.get(id))
    pending.delete(id)
  }

  return {
    ids: ids as ReadonlySet<number>,
    add: (id: number, show: () => void, { wait = false } = {}) => {
      ids.add(id)
      pending.set(id, wait ? setTimeout(() => showIfClaimed(id, show), delay) : undefined)
      if (!wait) {
        showIfClaimed(id, show)
      }
    },
    cancel,
    cancelAll: () => Array.from(pending.keys()).forEach(cancel),
  }
}
