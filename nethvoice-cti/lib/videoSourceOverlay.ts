// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { WhepPlayerState } from './whepPlayer'

export type VideoSourceOverlayMessage = 'waiting' | 'reconnecting' | null

export type VideoSourceOverlay =
  | { kind: 'none' }
  | { kind: 'paused' }
  | { kind: 'unavailable' }
  | { kind: 'loading'; message: VideoSourceOverlayMessage }
  | { kind: 'buffering'; message: Exclude<VideoSourceOverlayMessage, null> }

export const hasStreamFrame = ({
  status,
  hasPicture,
}: Pick<WhepPlayerState, 'status' | 'hasPicture'>) =>
  status === 'playing' || status === 'reconnecting' || (status === 'waiting' && hasPicture)

export const getStreamOverlay = (
  { status, hasPicture }: Pick<WhepPlayerState, 'status' | 'hasPicture'>,
  active: boolean,
): VideoSourceOverlay => {
  if (!active) return { kind: 'paused' }
  switch (status) {
    case 'unavailable':
      return { kind: 'unavailable' }
    case 'connecting':
      return { kind: 'loading', message: null }
    case 'waiting':
      return hasPicture
        ? { kind: 'buffering', message: 'waiting' }
        : { kind: 'loading', message: 'waiting' }
    case 'reconnecting':
      return hasPicture
        ? { kind: 'buffering', message: 'reconnecting' }
        : { kind: 'loading', message: 'reconnecting' }
    default:
      return { kind: 'none' }
  }
}

export const getImageOverlay = ({
  url,
  hasFailedImage,
  loaded,
}: {
  url?: string | null
  hasFailedImage: boolean
  loaded: boolean
}): VideoSourceOverlay => {
  if (hasFailedImage) return { kind: 'unavailable' }
  if (!url || !loaded) return { kind: 'loading', message: null }
  return { kind: 'none' }
}
