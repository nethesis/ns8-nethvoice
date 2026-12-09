// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Generates an MP3 audio file from a text, with the voice chosen by the user,
 * and shows its preview. The parent gets the generated file through
 * onGenerated, and null when the text or the voice change after generation.
 */

import { FC, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, InlineNotification } from '../common'
import { TextArea } from '../common/TextArea'
import { Select } from '../common/Select'
import { AiSparkIcon } from '../common/AiSparkIcon'
import { generateSpeech, TtsLimitScope } from '../../services/tts'

export interface TextToSpeechGeneratorProps {
  voices: Record<string, string[]>
  maxTextLength: number
  onGenerated: (file: File | null) => void
  disabled?: boolean
  // characters the user can still generate this month, null without limits
  remainingCharacters?: number | null
  limitScope?: TtsLimitScope
  // called when the usage of the month changes, to read it again
  onUsageChange?: () => void
}

// Same style as the section titles of the drawers that host the generator
const SECTION_TITLE_CLASS = 'text-base font-medium text-gray-700 dark:text-gray-200'

// "aura-2-cinzia-it" -> "Cinzia"
const getVoiceLabel = (voice: string) => {
  const parts = voice.split('-')
  const name = parts.length >= 2 ? parts[parts.length - 2] : voice
  return name.charAt(0).toUpperCase() + name.slice(1)
}

const getLanguageLabel = (code: string, uiLanguage: string) => {
  try {
    const name = new Intl.DisplayNames([uiLanguage], { type: 'language' }).of(code)
    if (name) {
      return name.charAt(0).toUpperCase() + name.slice(1)
    }
  } catch (error) {
    // fall back to the language code
  }
  return code.toUpperCase()
}

export const TextToSpeechGenerator: FC<TextToSpeechGeneratorProps> = ({
  voices,
  maxTextLength,
  onGenerated,
  disabled = false,
  remainingCharacters = null,
  limitScope = '',
  onUsageChange,
}) => {
  const { t, i18n } = useTranslation()
  const uiLanguage = (i18n.language || 'en').split('-')[0]

  const languageOptions = useMemo(
    () =>
      Object.keys(voices)
        .map((code) => ({ value: code, label: getLanguageLabel(code, uiLanguage) }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [voices, uiLanguage],
  )

  const [text, setText] = useState('')
  const [language, setLanguage] = useState('')
  const [voice, setVoice] = useState('')
  const [isGenerating, setIsGenerating] = useState(false)
  const [generateError, setGenerateError] = useState('')
  const [audioUrl, setAudioUrl] = useState('')
  const resultRef = useRef<HTMLDivElement>(null)

  // The loader, the error and the preview are below the button, often out of
  // the visible part of the drawer: bring them into view
  useEffect(() => {
    if (isGenerating || audioUrl || generateError) {
      resultRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [isGenerating, audioUrl, generateError])

  // Default language: the one of the interface, when it has voices
  useEffect(() => {
    if (language && voices[language]) {
      return
    }
    const defaultLanguage = voices[uiLanguage]
      ? uiLanguage
      : voices['en']
      ? 'en'
      : languageOptions[0]?.value || ''
    setLanguage(defaultLanguage)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voices, uiLanguage])

  const voiceOptions = useMemo(
    () => (voices[language] || []).map((model) => ({ value: model, label: getVoiceLabel(model) })),
    [voices, language],
  )

  useEffect(() => {
    if (!voiceOptions.find((option) => option.value === voice)) {
      setVoice(voiceOptions[0]?.value || '')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceOptions])

  // Stop a generation still running when the drawer closes
  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => {
    return () => abortRef.current?.abort()
  }, [])

  // Release the preview audio
  useEffect(() => {
    return () => {
      if (audioUrl) {
        URL.revokeObjectURL(audioUrl)
      }
    }
  }, [audioUrl])

  // A generated audio no longer matches the text or the voice
  const resetGenerated = () => {
    if (audioUrl) {
      setAudioUrl('')
      onGenerated(null)
    }
  }

  const textLength = text.trim().length
  const isTooLong = text.length > maxTextLength
  // The server counts the characters of the trimmed text, not UTF-16 units
  const usedCharacters = Array.from(text.trim()).length
  const hasLimit = remainingCharacters !== null
  const isLimitReached = hasLimit && remainingCharacters <= 0
  const isOverRemaining = hasLimit && !isLimitReached && usedCharacters > remainingCharacters
  const limitReachedMessage =
    limitScope === 'pbx'
      ? t('TextToSpeech.The PBX has used all the characters of this month')
      : t('TextToSpeech.You have used all your characters of this month')

  // The 429 answer of a blob request is a blob: read the limit reached
  const getLimitScope = async (error: any): Promise<TtsLimitScope> => {
    try {
      const body = JSON.parse(await error?.response?.data?.text())
      return body?.data?.limit_scope || ''
    } catch (parseError) {
      return ''
    }
  }

  const generate = async () => {
    setGenerateError('')
    setIsGenerating(true)
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const blob = await generateSpeech(text.trim(), voice, controller.signal)
      if (controller.signal.aborted) {
        return
      }
      const file = new File([blob], `tts-${Date.now()}.mp3`, { type: 'audio/mpeg' })
      setAudioUrl(URL.createObjectURL(file))
      onGenerated(file)
      onUsageChange?.()
    } catch (error: any) {
      if (controller.signal.aborted) {
        return
      }
      const status = error?.response?.status
      if (status === 429) {
        const scope = await getLimitScope(error)
        setGenerateError(
          scope === 'pbx'
            ? t('TextToSpeech.The PBX has used all the characters of this month')
            : t('TextToSpeech.The text exceeds the characters left this month'),
        )
        onUsageChange?.()
      } else {
        setGenerateError(
          status === 503
            ? t('TextToSpeech.Text to speech is not available')
            : t('TextToSpeech.Something went wrong'),
        )
      }
    } finally {
      if (!controller.signal.aborted) {
        setIsGenerating(false)
      }
    }
  }

  return (
    <div className='flex flex-col gap-8'>
      <div className='flex flex-col gap-3'>
        <label htmlFor='tts-text' className={SECTION_TITLE_CLASS}>
          {t('TextToSpeech.Text')}
        </label>
        <TextArea
          id='tts-text'
          placeholder={t('TextToSpeech.Type the text to read aloud') || ''}
          rows={6}
          value={text}
          disabled={disabled || isGenerating}
          error={isTooLong || isOverRemaining}
          helper={
            isTooLong
              ? t('TextToSpeech.Text must contain at most {{max}} characters', {
                  max: maxTextLength.toLocaleString(uiLanguage),
                }) || ''
              : isOverRemaining
              ? t('TextToSpeech.The text exceeds the characters left this month') || ''
              : t('TextToSpeech.{{count}} of {{max}} characters', {
                  count: text.length.toLocaleString(uiLanguage) as any,
                  max: maxTextLength.toLocaleString(uiLanguage),
                }) || ''
          }
          onChange={(event) => {
            setText(event.target.value)
            resetGenerated()
          }}
        />
      </div>

      <div className='flex flex-col gap-3'>
        <label htmlFor='tts-language' className={SECTION_TITLE_CLASS}>
          {t('TextToSpeech.Language')}
        </label>
        <Select
          id='tts-language'
          options={languageOptions}
          value={language}
          disabled={disabled || isGenerating}
          onChange={(value) => {
            setLanguage(value)
            resetGenerated()
          }}
        />
      </div>

      <div className='flex flex-col gap-3'>
        <label htmlFor='tts-voice' className={SECTION_TITLE_CLASS}>
          {t('TextToSpeech.Voice')}
        </label>
        <Select
          id='tts-voice'
          options={voiceOptions}
          value={voice}
          disabled={disabled || isGenerating || !voiceOptions.length}
          onChange={(value) => {
            setVoice(value)
            resetGenerated()
          }}
        />
      </div>

      {isLimitReached && !disabled && (
        <InlineNotification type='warning' title={t('TextToSpeech.Monthly limit reached')}>
          <p>{limitReachedMessage}</p>
        </InlineNotification>
      )}

      <div className='flex flex-col gap-3'>
        {hasLimit && !isLimitReached && (
          <p className='text-sm text-gray-600 dark:text-gray-300'>
            {t('TextToSpeech.{{count}} characters left this month', {
              count: remainingCharacters as any,
              formatted: remainingCharacters.toLocaleString(uiLanguage),
            })}{' '}
            {t('TextToSpeech.Every generation uses the characters of its text')}
          </p>
        )}
        <div>
          <Button
            variant='ai'
            onClick={generate}
            disabled={
              disabled ||
              isGenerating ||
              !textLength ||
              isTooLong ||
              !voice ||
              isLimitReached ||
              isOverRemaining
            }
          >
            <AiSparkIcon className='mr-3 h-4 w-4' />
            <span className='bg-gradient-to-r from-indigo-600 to-pink-600 bg-clip-text text-transparent group-hover:from-indigo-700 group-hover:to-pink-700 dark:from-indigo-500 dark:to-pink-500 dark:group-hover:bg-gradient-to-b dark:group-hover:from-indigo-300 dark:group-hover:to-pink-300'>
              {t('TextToSpeech.Generate audio')}
            </span>
          </Button>
        </div>
      </div>

      <div ref={resultRef} className='flex flex-col gap-8 empty:hidden'>
        {generateError && (
          <InlineNotification type='error' title={t('TextToSpeech.Cannot generate audio')}>
            <p>{generateError}</p>
          </InlineNotification>
        )}

        {isGenerating && (
          <div
            role='status'
            aria-live='polite'
            className='flex items-center gap-4 rounded-lg border border-gray-300 bg-gray-100 p-4 dark:border-gray-600 dark:bg-gray-800'
          >
            <AiSparkIcon className='h-6 w-6 shrink-0' animate />
            <div className='flex flex-col gap-1'>
              <span className='text-sm font-medium text-gray-900 dark:text-gray-50'>
                {t('TextToSpeech.Generating audio…')}
              </span>
              <span className='text-sm font-normal text-gray-700 dark:text-gray-200'>
                {t('TextToSpeech.Generation may take up to a minute')}
              </span>
            </div>
          </div>
        )}

        {audioUrl && !isGenerating && (
          <div className='flex flex-col gap-3'>
            <h4 className={SECTION_TITLE_CLASS}>{t('TextToSpeech.Preview')}</h4>
            <audio
              controls
              src={audioUrl}
              className='w-full dark:[color-scheme:dark]'
              aria-label={t('TextToSpeech.Preview') || ''}
            />
          </div>
        )}
      </div>
    </div>
  )
}
