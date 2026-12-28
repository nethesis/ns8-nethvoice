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
  const timers = new Set<ReturnType<typeof setTimeout>>()
  let isActive = true

  const showIfClaimed = async (id: number, show: () => void) => {
    const isClaimed = await claim(id)
    if (isClaimed && isActive) {
      show()
    }
  }

  return {
    ids: ids as ReadonlySet<number>,
    add: (id: number, show: () => void, { wait = false } = {}) => {
      ids.add(id)
      if (!wait) {
        showIfClaimed(id, show)
        return
      }
      const timer = setTimeout(() => {
        timers.delete(timer)
        showIfClaimed(id, show)
      }, delay)
      timers.add(timer)
    },
    stop: () => {
      isActive = false
      timers.forEach((timer) => clearTimeout(timer))
      timers.clear()
    },
  }
}
