// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Generates an MP3 audio file from a text, with the voice chosen by the user,
 * and shows its preview. The parent gets the generated file through
 * onGenerated, and null while the text, the language or the voice differ
 * from the ones of the generated audio. Before saving, the parent calls
 * validate(): it shows what is missing and tells whether the audio is ready.
 */

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, InlineNotification } from '../common'
import { TextArea } from '../common/TextArea'
import { Select } from '../common/Select'
import { AiSparkIcon } from '../common/AiSparkIcon'
import { AudioPreview } from '../common/AudioPreview'
import { generateSpeech, TtsLimitScope } from '../../services/tts'

export interface TextToSpeechGeneratorProps {
  voices: Record<string, string[]>
  maxTextLength: number
  onGenerated: (file: File | null) => void
  // what the audio becomes: it changes the examples and the messages
  kind?: 'message' | 'announcement'
  // name of the user, for the example of the voicemail message
  userName?: string
  disabled?: boolean
  // the voices could not be read
  loadError?: boolean
  // characters the user can still generate this month, null without limits
  remainingCharacters?: number | null
  limitScope?: TtsLimitScope
  // called when the usage of the month changes, to read it again
  onUsageChange?: () => void
}

export interface TextToSpeechGeneratorHandle {
  // shows what is missing and returns true when the audio matches the text
  validate: () => boolean
}

interface GeneratedAudio {
  text: string
  language: string
  voice: string
  file: File
  url: string
}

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

// Spinner with the colors of the AI button
const AiSpinner = () => (
  <svg className='h-4 w-4 shrink-0 animate-spin' viewBox='0 0 16 16' aria-hidden='true'>
    <circle
      cx='8'
      cy='8'
      r='6.5'
      fill='none'
      strokeWidth='2'
      className='stroke-indigo-200 dark:stroke-indigo-900'
    />
    <path
      d='M8 1.5a6.5 6.5 0 0 1 6.5 6.5'
      fill='none'
      strokeWidth='2'
      strokeLinecap='round'
      className='stroke-pink-600 dark:stroke-pink-500'
    />
  </svg>
)

export const TextToSpeechGenerator = forwardRef<
  TextToSpeechGeneratorHandle,
  TextToSpeechGeneratorProps
>(
  (
    {
      voices,
      maxTextLength,
      onGenerated,
      kind = 'message',
      userName = '',
      disabled = false,
      loadError = false,
      remainingCharacters = null,
      limitScope = '',
      onUsageChange,
    },
    ref,
  ) => {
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
    const [generated, setGenerated] = useState<GeneratedAudio | null>(null)
    // the text is empty and the user asked to generate or to save
    const [isTextMissing, setIsTextMissing] = useState(false)
    // the user asked to save without a generated audio matching the text
    const [isAudioMissing, setIsAudioMissing] = useState(false)
    const resultRef = useRef<HTMLDivElement>(null)

    // Spaces at the start and at the end are not read and not counted
    const trimmedText = text.trim()
    const isStale =
      !!generated &&
      (generated.text !== trimmedText ||
        generated.language !== language ||
        generated.voice !== voice)
    const isCurrent = !!generated && !isStale

    // The parent saves only an audio that matches the text
    useEffect(() => {
      onGenerated(generated && !isStale ? generated.file : null)
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [generated, isStale])

    // The error and the preview are below the button, often out of the visible
    // part of the drawer: bring them into view
    useEffect(() => {
      if (generated || generateError) {
        resultRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      }
    }, [generated, generateError])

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
      () =>
        (voices[language] || []).map((model) => ({ value: model, label: getVoiceLabel(model) })),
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
        if (generated) {
          URL.revokeObjectURL(generated.url)
        }
      }
    }, [generated])

    // The server counts the characters of the trimmed text, not UTF-16 units
    const usedCharacters = Array.from(trimmedText).length
    const isTooLong = usedCharacters > maxTextLength
    const hasLimit = remainingCharacters !== null
    const isLimitReached = hasLimit && remainingCharacters <= 0
    // The characters left already exclude the audio just generated
    const isOverRemaining =
      hasLimit && !isLimitReached && !isCurrent && usedCharacters > remainingCharacters
    const limitReachedMessage =
      limitScope === 'pbx'
        ? t('TextToSpeech.The PBX has used all the characters of this month')
        : t('TextToSpeech.You have used all your characters of this month')

    useImperativeHandle(ref, () => ({
      validate: () => {
        // the audio of the previous text is about to be replaced
        if (isGenerating) {
          return false
        }
        if (!trimmedText) {
          setIsTextMissing(true)
          return false
        }
        if (!generated || isStale) {
          setIsAudioMissing(true)
          return false
        }
        return true
      },
    }))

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
      if (!trimmedText) {
        setIsTextMissing(true)
        return
      }
      if (isTooLong || isOverRemaining) {
        return
      }
      setGenerateError('')
      setIsAudioMissing(false)
      setIsGenerating(true)
      const request = { text: trimmedText, language, voice }
      const controller = new AbortController()
      abortRef.current = controller
      try {
        const blob = await generateSpeech(trimmedText, voice, controller.signal)
        if (controller.signal.aborted) {
          return
        }
        const file = new File([blob], `tts-${Date.now()}.mp3`, { type: 'audio/mpeg' })
        setGenerated({ ...request, file, url: URL.createObjectURL(file) })
        onUsageChange?.()
      } catch (error: any) {
        if (controller.signal.aborted) {
          return
        }
        const status = error?.response?.status
        const scope = status === 429 ? await getLimitScope(error) : ''
        if (scope) {
          setGenerateError(
            scope === 'pbx'
              ? t('TextToSpeech.The PBX has used all the characters of this month')
              : t('TextToSpeech.The text exceeds the characters left this month'),
          )
          onUsageChange?.()
        } else if (status === 429) {
          // too many requests from the same address, not a monthly limit
          setGenerateError(t('TextToSpeech.Too many requests'))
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

    const textError = isTooLong
      ? t('TextToSpeech.Text must contain at most {{max}} characters', {
          max: maxTextLength.toLocaleString(uiLanguage),
        })
      : isOverRemaining
      ? t('TextToSpeech.The text exceeds the characters left this month')
      : isTextMissing
      ? t('TextToSpeech.Enter the text to read aloud')
      : ''

    const placeholder =
      kind === 'announcement'
        ? t('TextToSpeech.Announcement example')
        : t('TextToSpeech.Message example', { name: userName || t('TextToSpeech.Example name') })

    const buttonLabel = isGenerating
      ? t('TextToSpeech.Generating audio…')
      : generated
      ? t('TextToSpeech.Generate again')
      : t('TextToSpeech.Generate audio')

    const audioMissingMessage = isStale
      ? t('TextToSpeech.Generate the audio again to match the text')
      : kind === 'announcement'
      ? t('TextToSpeech.Generate the audio to create the announcement')
      : t('TextToSpeech.Generate the audio to create the message')

    return (
      <div className='flex flex-col gap-8'>
        <TextArea
          id='tts-text'
          label={t('TextToSpeech.Text') || ''}
          placeholder={placeholder || ''}
          rows={5}
          value={text}
          disabled={disabled || isGenerating}
          error={!!textError}
          helper={
            textError ||
            t('TextToSpeech.{{count}} of {{max}} characters', {
              count: usedCharacters.toLocaleString(uiLanguage) as any,
              max: maxTextLength.toLocaleString(uiLanguage),
            }) ||
            ''
          }
          onChange={(event) => {
            setText(event.target.value)
            setIsTextMissing(false)
          }}
        />

        <Select
          id='tts-language'
          label={t('TextToSpeech.Language')}
          options={languageOptions}
          value={language}
          disabled={disabled || isGenerating}
          onChange={setLanguage}
        />

        <Select
          id='tts-voice'
          label={t('TextToSpeech.Voice')}
          options={voiceOptions}
          value={voice}
          disabled={disabled || isGenerating || !voiceOptions.length}
          onChange={setVoice}
        />

        {loadError && (
          <InlineNotification type='error' title={t('TextToSpeech.Cannot load the voices')}>
            <p>{t('TextToSpeech.Close the drawer and try again later')}</p>
          </InlineNotification>
        )}

        {/* The voices were read, then text to speech stopped working */}
        {disabled && !!languageOptions.length && (
          <InlineNotification type='warning' title={t('TextToSpeech.Not available right now')}>
            <p>
              {isCurrent
                ? t('TextToSpeech.You can still save the audio already generated')
                : t('TextToSpeech.Close the drawer and try again later')}
            </p>
          </InlineNotification>
        )}

        {isLimitReached && !disabled && (
          <InlineNotification type='warning' title={t('TextToSpeech.Monthly limit reached')}>
            <p>{limitReachedMessage}</p>
          </InlineNotification>
        )}

        <div className='flex flex-col gap-4'>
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
              disabled={disabled || isGenerating || !voice || isLimitReached}
            >
              {isGenerating ? <AiSpinner /> : <AiSparkIcon className='h-4 w-4' />}
              <span className='ml-3 bg-[linear-gradient(to_right,var(--tts-from),var(--tts-to))] bg-clip-text text-transparent [--tts-from:var(--color-indigo-600)] [--tts-to:var(--color-pink-600)] group-enabled:group-hover:[--tts-from:var(--color-indigo-700)] group-enabled:group-hover:[--tts-to:var(--color-pink-700)] dark:[--tts-from:var(--color-indigo-500)] dark:[--tts-to:var(--color-pink-500)] dark:group-enabled:group-hover:[--tts-from:var(--color-indigo-300)] dark:group-enabled:group-hover:[--tts-to:var(--color-pink-300)]'>
                {buttonLabel}
              </span>
            </Button>
            <p role='status' aria-live='polite' className='empty:hidden'>
              {isGenerating && (
                <span className='mt-2 block text-sm text-gray-500 dark:text-gray-400'>
                  {t('TextToSpeech.This can take up to a minute')}
                </span>
              )}
            </p>
            {!isGenerating && isAudioMissing && (generated ? isStale : true) && (
              <p className='mt-2 text-sm text-rose-700 dark:text-rose-400'>{audioMissingMessage}</p>
            )}
          </div>

          <div ref={resultRef} className='flex flex-col gap-4 empty:hidden'>
            {generateError && (
              <InlineNotification type='error' title={t('TextToSpeech.Cannot generate audio')}>
                <p>{generateError}</p>
              </InlineNotification>
            )}

            {isStale && !isGenerating && !isAudioMissing && (
              <InlineNotification type='info' title={t('TextToSpeech.Preview out of date')}>
                <p>{t('TextToSpeech.Generate the audio again to update the preview')}</p>
              </InlineNotification>
            )}

            {isCurrent && !isGenerating && (
              <AudioPreview src={generated.url} label={t('TextToSpeech.Preview') || ''} />
            )}
          </div>
        </div>
      </div>
    )
  },
)

TextToSpeechGenerator.displayName = 'TextToSpeechGenerator'
