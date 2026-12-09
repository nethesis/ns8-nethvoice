//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { defineQuery, useQuery } from '@pinia/colada'
import { getTextToSpeechLimits, TEXT_TO_SPEECH_LIMITS_KEY } from '@/lib/integrations/textToSpeech'
import { useLoginStore } from '@/stores/login'

export const useTextToSpeechLimits = defineQuery(() => {
  const loginStore = useLoginStore()

  const { state, asyncStatus, ...rest } = useQuery({
    key: () => [TEXT_TO_SPEECH_LIMITS_KEY],
    enabled: () => loginStore.isAuthenticated,
    query: () => getTextToSpeechLimits(),
  })

  return { state, asyncStatus, ...rest }
})
