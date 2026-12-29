// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Dropdown item that opens the creation of an audio message from text.
 * Hidden without the Text to Speech permission, disabled while the PBX
 * cannot synthesize speech.
 */

import { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { Dropdown } from '../common'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faAiSpark } from '../common/AiSparkIcon'
import { TextToSpeechState } from '../../hooks/useTextToSpeech'

export interface TextToSpeechMenuItemProps {
  tts: TextToSpeechState
  onClick: () => void
  // spacing of the icon, to match the other items of the menu
  iconClassName?: string
}

export const TextToSpeechMenuItem: FC<TextToSpeechMenuItemProps> = ({
  tts,
  onClick,
  iconClassName = '',
}) => {
  const { t } = useTranslation()

  if (!tts.enabled) {
    return null
  }
  const disabled = !tts.available

  return (
    <Dropdown.Item onClick={onClick} disabled={disabled}>
      <FontAwesomeIcon
        icon={faAiSpark}
        className={`text-iconSecondaryNeutral dark:text-iconSecondaryNeutralDark ${iconClassName}`}
        aria-hidden='true'
      />
      <div className='flex flex-col'>
        <span>{t('TextToSpeech.Generate from text')}</span>
        {disabled && !tts.loading && (
          <span className='text-xs'>
            {tts.error
              ? t('TextToSpeech.Not available right now')
              : t('TextToSpeech.Requires the Deepgram integration')}
          </span>
        )}
      </div>
    </Dropdown.Item>
  )
}
