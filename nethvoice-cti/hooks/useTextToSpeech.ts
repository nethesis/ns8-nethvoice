// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useState } from 'react'
import { useSelector } from 'react-redux'
import { RootState } from '../store'
import { getTtsVoices, TtsLimitScope, TtsVoices } from '../services/tts'

export interface TextToSpeechState {
  // the user profile has the CTI and the Text to Speech permissions
  enabled: boolean
  // the PBX can synthesize speech (Deepgram integration configured)
  available: boolean
  loading: boolean
  // the voices could not be read
  error: boolean
  maxTextLength: number
  voices: Record<string, string[]>
  // characters the user can still generate this month, null without limits
  remainingCharacters: number | null
  limitScope: TtsLimitScope
  // reads the voices and the usage again, e.g. after a generation
  refresh: () => void
}

const DEFAULT_MAX_TEXT_LENGTH = 1000
// the same object on every render, for the memos of the generator
const NO_VOICES: Record<string, string[]> = {}

/**
 * Returns whether the user can generate audio messages from text, and the
 * voices to choose from. The voices are read only while active.
 */
export const useTextToSpeech = (active = true): TextToSpeechState => {
  const profile = useSelector((state: RootState) => state.user.profile)
  // the CTI permission keeps its child permissions when it is disabled
  const ctiPermission = profile?.macro_permissions?.nethvoice_cti
  const enabled = !!ctiPermission?.value && !!ctiPermission?.permissions?.text_to_speech?.value

  const [data, setData] = useState<TtsVoices | null>(null)
  const [loading, setLoading] = useState(enabled && active)
  const [error, setError] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const refresh = useCallback(() => setReloadKey((key) => key + 1), [])

  useEffect(() => {
    if (!enabled || !active) {
      setData(null)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    getTtsVoices()
      .then((result) => {
        if (!cancelled) {
          // Satellite down after a generation: keep the voices read before, so
          // the audio already generated still matches its voice and can be saved
          setData((previous) =>
            !result?.available && previous?.available ? { ...previous, available: false } : result,
          )
          setError(false)
        }
      })
      .catch((error) => {
        // Keep the data read before: a failed refresh does not disable the generator
        console.error('Cannot retrieve text to speech voices', error)
        if (!cancelled) setError(true)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [enabled, active, reloadKey])

  return {
    enabled,
    available: enabled && !!data?.available,
    loading,
    error: error && !data,
    maxTextLength: data?.max_text_length || DEFAULT_MAX_TEXT_LENGTH,
    voices: data?.voices || NO_VOICES,
    remainingCharacters: data?.usage?.remaining_characters ?? null,
    limitScope: data?.usage?.limit_scope || '',
    refresh,
  }
}
