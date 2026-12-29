// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

const openModals = new Set<symbol>()
const listeners = new Set<() => void>()

const notify = () => listeners.forEach((listener) => listener())

export const isModalOpen = (): boolean => openModals.size > 0

export const registerModal = () => {
  const modal = Symbol('modal')
  openModals.add(modal)
  notify()

  return () => {
    if (openModals.delete(modal)) {
      notify()
    }
  }
}

export const subscribeToModals = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
