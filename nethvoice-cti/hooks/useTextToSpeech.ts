// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from 'react'
import { useSelector } from 'react-redux'
import { RootState } from '../store'
import { getTtsVoices, TtsVoices } from '../services/tts'

export interface TextToSpeechState {
  // the user profile has the Text to Speech permission
  enabled: boolean
  // the PBX can synthesize speech (Deepgram integration configured)
  available: boolean
  loading: boolean
  maxTextLength: number
  voices: Record<string, string[]>
}

const DEFAULT_MAX_TEXT_LENGTH = 1000

/**
 * Returns whether the user can generate audio messages from text, and the
 * voices to choose from
 */
export const useTextToSpeech = (): TextToSpeechState => {
  const profile = useSelector((state: RootState) => state.user.profile)
  const enabled = !!profile?.macro_permissions?.nethvoice_cti?.permissions?.text_to_speech?.value

  const [data, setData] = useState<TtsVoices | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!enabled) {
      setData(null)
      return
    }
    let cancelled = false
    setLoading(true)
    getTtsVoices()
      .then((result) => {
        if (!cancelled) setData(result)
      })
      .catch((error) => {
        console.error('Cannot retrieve text to speech voices', error)
        if (!cancelled) setData(null)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [enabled])

  return {
    enabled,
    available: enabled && !!data?.available,
    loading,
    maxTextLength: data?.max_text_length || DEFAULT_MAX_TEXT_LENGTH,
    voices: data?.voices || {},
  }
}
