// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Contains the request to the APIs for text to speech
 */

import axios from 'axios'

export type TtsLimitScope = 'user' | 'pbx' | ''

export interface TtsUsage {
  // "YYYY-MM"
  month: string
  // characters the user can still generate this month, null without limits
  remaining_characters: number | null
  // the monthly limit nearest to be reached
  limit_scope: TtsLimitScope
}

export interface TtsVoices {
  available: boolean
  max_text_length: number
  // voices grouped by language code, e.g. { it: ['aura-2-cinzia-it'] }
  voices: Record<string, string[]>
  usage: TtsUsage | null
}

/**
 * Get whether text to speech is available and its voices
 */
export const getTtsVoices = async (): Promise<TtsVoices> => {
  const res = await axios.get('/tts/voices')
  return res.data.data
}

/**
 * Generate the MP3 audio of a text spoken by a voice
 */
export const generateSpeech = async (
  text: string,
  voice: string,
  signal?: AbortSignal,
): Promise<Blob> => {
  const res = await axios.post('/tts/generate', { text, voice }, { responseType: 'blob', signal })
  return res.data
}
