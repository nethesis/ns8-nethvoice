// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Preview of an audio file: play and pause, elapsed time, waveform to seek
 * with the pointer or the arrow keys, and duration.
 */

import { FC, KeyboardEvent, PointerEvent, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPause, faPlay } from '@fortawesome/free-solid-svg-icons'
import classNames from 'classnames'
import { Button } from './Button'
import { CustomThemedTooltip } from './CustomThemedTooltip'

export interface AudioPreviewProps {
  // URL of the audio file (object URL or data URL)
  src: string
  label?: string
  className?: string
}

const BAR_COUNT = 56
const DEFAULT_PEAKS: number[] = Array(BAR_COUNT).fill(40)
// larger files keep the flat waveform: decoding them takes too much memory
const MAX_DECODED_BYTES = 20 * 1024 * 1024

const formatTime = (seconds: number) => {
  const value = Number.isFinite(seconds) ? Math.max(0, seconds) : 0
  return `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`
}

// Peaks of the audio, from 15 to 100, one for each bar of the waveform, and
// its duration, as the audio element may not know it (e.g. MP3 without header)
const decodeAudio = async (src: string): Promise<{ peaks: number[]; duration: number } | null> => {
  const AudioContextClass =
    typeof window !== 'undefined'
      ? window.AudioContext || (window as any).webkitAudioContext
      : undefined
  if (!AudioContextClass) {
    return null
  }
  const context = new AudioContextClass()
  try {
    const buffer = await (await fetch(src)).arrayBuffer()
    if (buffer.byteLength > MAX_DECODED_BYTES) {
      return null
    }
    const audio = await context.decodeAudioData(buffer)
    const data = audio.getChannelData(0)
    const size = Math.max(1, Math.floor(data.length / BAR_COUNT))
    const peaks = Array.from({ length: BAR_COUNT }, (_, bar) => {
      let peak = 0
      for (let i = bar * size; i < Math.min(data.length, (bar + 1) * size); i++) {
        peak = Math.max(peak, Math.abs(data[i]))
      }
      return peak
    })
    const max = Math.max(...peaks) || 1
    return {
      peaks: peaks.map((peak) => Math.round(15 + (peak / max) * 85)),
      duration: audio.duration,
    }
  } catch (error) {
    return null
  } finally {
    context.close?.()
  }
}

export const AudioPreview: FC<AudioPreviewProps> = ({ src, label, className }) => {
  const { t } = useTranslation()
  const tooltipId = `audio-preview-${useId()}`
  const audioRef = useRef<HTMLAudioElement>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  // duration of the decoded audio, used when the audio element has none
  const decodedDurationRef = useRef(0)
  const [peaks, setPeaks] = useState<number[]>(DEFAULT_PEAKS)

  useEffect(() => {
    let active = true
    setIsPlaying(false)
    setCurrentTime(0)
    setDuration(0)
    setPeaks(DEFAULT_PEAKS)
    decodedDurationRef.current = 0
    decodeAudio(src).then((decoded) => {
      if (active && decoded) {
        setPeaks(decoded.peaks)
        decodedDurationRef.current = decoded.duration
        setDuration((current) => current || decoded.duration)
      }
    })
    return () => {
      active = false
    }
  }, [src])

  // timeupdate fires a few times a second: while playing, read the time at
  // every frame to move the playhead smoothly
  useEffect(() => {
    if (!isPlaying) {
      return
    }
    let frame = 0
    const tick = () => {
      if (audioRef.current) {
        setCurrentTime(audioRef.current.currentTime)
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [isPlaying])

  const updateDuration = (value: number) => {
    setDuration(Number.isFinite(value) && value > 0 ? value : decodedDurationRef.current)
  }

  const togglePlay = () => {
    const audio = audioRef.current
    if (!audio) {
      return
    }
    if (audio.paused) {
      audio.play().catch(() => setIsPlaying(false))
    } else {
      audio.pause()
    }
  }

  const seek = (time: number) => {
    const audio = audioRef.current
    if (!audio || !duration) {
      return
    }
    const value = Math.max(0, Math.min(duration, time))
    if (!Number.isFinite(value)) {
      return
    }
    audio.currentTime = value
    setCurrentTime(value)
  }

  const seekToPointer = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    seek(((event.clientX - rect.left) / rect.width) * duration)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      seek(currentTime + 1)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      seek(currentTime - 1)
    } else if (event.key === 'PageUp') {
      seek(currentTime + 10)
    } else if (event.key === 'PageDown') {
      seek(currentTime - 10)
    } else if (event.key === 'Home') {
      seek(0)
    } else if (event.key === 'End') {
      seek(duration)
    } else {
      return
    }
    event.preventDefault()
  }

  const progress = duration ? currentTime / duration : 0
  const playLabel = isPlaying ? t('Common.Pause preview') : t('Common.Play preview')

  return (
    <div className={className}>
      {label && (
        <div className='mb-2 text-sm font-medium text-gray-700 dark:text-gray-200'>{label}</div>
      )}
      <div className='flex items-center gap-3 rounded-lg bg-white py-3 pl-3 pr-4 shadow-xs dark:bg-gray-950'>
        <audio
          ref={audioRef}
          src={src}
          preload='metadata'
          onLoadedMetadata={(event) => updateDuration(event.currentTarget.duration)}
          onDurationChange={(event) => updateDuration(event.currentTarget.duration)}
          onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => setIsPlaying(false)}
        />
        <Button
          variant='ghost'
          className='h-9 w-9 shrink-0 p-0!'
          aria-label={playLabel}
          data-tooltip-id={tooltipId}
          data-tooltip-content={playLabel}
          onClick={togglePlay}
        >
          <FontAwesomeIcon
            icon={isPlaying ? faPause : faPlay}
            className='h-4 w-4'
            aria-hidden='true'
          />
        </Button>
        <CustomThemedTooltip id={tooltipId} place='top' positionStrategy='fixed' />
        <span className='w-10 shrink-0 text-sm tabular-nums text-gray-900 dark:text-gray-50'>
          {formatTime(currentTime)}
        </span>
        <div
          role='slider'
          tabIndex={0}
          aria-label={t('Common.Seek') || ''}
          aria-disabled={!duration}
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(currentTime)}
          aria-valuetext={t('Common.Time of duration', {
            time: formatTime(currentTime),
            duration: formatTime(duration),
          })}
          className='relative flex h-8 flex-1 cursor-pointer touch-none select-none items-center gap-0.5 rounded-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primaryLight dark:focus-visible:ring-primaryDark'
          onPointerDown={(event) => {
            if (event.button !== 0) {
              return
            }
            event.currentTarget.setPointerCapture(event.pointerId)
            seekToPointer(event)
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              seekToPointer(event)
            }
          }}
          onPointerUp={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              event.currentTarget.releasePointerCapture(event.pointerId)
            }
          }}
          onKeyDown={onKeyDown}
        >
          {/* the played part is the same waveform in the primary color, cut at
              the playhead, so that the color moves with it */}
          {['bg-gray-300 dark:bg-gray-600', 'bg-primary dark:bg-primaryDark'].map(
            (color, layer) => (
              <span
                key={color}
                aria-hidden='true'
                className='pointer-events-none absolute inset-0 flex items-center gap-0.5'
                style={layer ? { clipPath: `inset(0 ${(1 - progress) * 100}% 0 0)` } : undefined}
              >
                {peaks.map((peak, index) => (
                  <span
                    key={index}
                    style={{ height: `${peak}%` }}
                    className={classNames('min-w-0 flex-1 rounded-full', color)}
                  />
                ))}
              </span>
            ),
          )}
          {currentTime > 0 && (
            <span
              aria-hidden='true'
              className='pointer-events-none absolute -top-1 flex h-9 -translate-x-1/2 flex-col items-center'
              style={{ left: `${progress * 100}%` }}
            >
              <span className='h-1.5 w-1.5 rounded-full bg-gray-900 dark:bg-gray-50' />
              <span className='w-px flex-1 bg-gray-900 dark:bg-gray-50' />
            </span>
          )}
        </div>
        <span className='w-10 shrink-0 text-right text-sm tabular-nums text-gray-500 dark:text-gray-400'>
          {formatTime(duration)}
        </span>
      </div>
    </div>
  )
}
