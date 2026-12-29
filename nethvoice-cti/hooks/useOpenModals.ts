// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useSyncExternalStore } from 'react'
import { isModalOpen, registerModal, subscribeToModals } from '../lib/openModals'

export const useRegisterModal = (isShown: boolean) => {
  useEffect(() => (isShown ? registerModal() : undefined), [isShown])
}

export const useIsModalOpen = (): boolean =>
  useSyncExternalStore(subscribeToModals, isModalOpen, () => false)
