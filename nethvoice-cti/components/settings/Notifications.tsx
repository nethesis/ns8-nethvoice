// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { FC, ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { debounce } from 'lodash'
import { useTranslation } from 'react-i18next'
import { useDispatch, useSelector } from 'react-redux'
import type { NotificationPreferences } from '../../lib/notificationCenter'
import {
  areQuietHoursValid,
  quietHoursErrors,
  systemAlertStatus,
  updateType,
  visibleTypes,
  wantsSystemAlerts,
} from '../../lib/notificationPreferences'
import { getErrorDescription } from '../../lib/notifications'
import type { PreferencesResult } from '../../lib/notificationSync'
import { getUserInfo } from '../../services/user'
import { Dispatch, RootState, store } from '../../store'
import { Button, InlineNotification, Switch, TextInput } from '../common'
import { Skeleton } from '../common/Skeleton'
import { getNotificationTitle } from '../notifications/notificationTexts'

const SKELETON_GROUPS = 3
const TYPING_DELAY_MS = 1000

type QuietHours = NotificationPreferences['quiet_hours']

const PreferenceGroup: FC<{ title: string; children: ReactNode }> = ({ title, children }) => (
  <fieldset className='flex min-w-0 flex-col gap-3'>
    <legend className='mb-3 text-sm font-medium leading-5 text-secondaryNeutral dark:text-secondaryNeutralDark'>
      {title}
    </legend>
    {children}
  </fieldset>
)

const PreferenceSwitch: FC<{
  label: string
  description?: string
  on: boolean
  disabled?: boolean
  onChange: (on: boolean) => void
}> = ({ onChange, ...props }) => <Switch {...props} changed={onChange} className='justify-end' />

const SystemAlertNotice: FC<{ onAnswer: () => void }> = ({ onAnswer }) => {
  const { t } = useTranslation()
  const [status, setStatus] = useState(() => systemAlertStatus(window))

  useEffect(() => {
    const refresh = () => setStatus(systemAlertStatus(window))
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])

  const askPermission = async () => {
    await Notification.requestPermission()
    setStatus(systemAlertStatus(window))
    if (Notification.permission !== 'default') {
      onAnswer()
    }
  }

  switch (status) {
    case 'default':
      return (
        <div className='flex flex-col items-start gap-4'>
          <InlineNotification
            type='info'
            title={t('Notifications.System notifications not allowed yet')}
          >
            {t('Notifications.System notifications not allowed yet description')}
          </InlineNotification>
          <Button type='button' variant='white' onClick={askPermission}>
            {t('Notifications.Allow system notifications')}
          </Button>
        </div>
      )
    case 'denied':
      return (
        <InlineNotification type='warning' title={t('Notifications.System notifications blocked')}>
          {t('Notifications.System notifications blocked description')}
        </InlineNotification>
      )
    case 'unavailable':
      return (
        <InlineNotification type='info' title={t('Notifications.System notifications unavailable')}>
          {t('Notifications.System notifications unavailable description')}
        </InlineNotification>
      )
    default:
      return null
  }
}

const QuietHoursFields: FC<{ saved: QuietHours; onSave: (quietHours: QuietHours) => void }> = ({
  saved,
  onSave,
}) => {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<QuietHours | null>(null)
  const [visited, setVisited] = useState({ start: false, end: false })
  const startId = useId()
  const endId = useId()
  const onSaveRef = useRef(onSave)
  onSaveRef.current = onSave

  const saveLater = useMemo(
    () =>
      debounce((quietHours: QuietHours) => {
        onSaveRef.current(quietHours)
        setDraft(null)
      }, TYPING_DELAY_MS),
    [],
  )
  useEffect(() => () => void saveLater.flush(), [saveLater])

  const quietHours = draft ?? saved
  const errors = quietHoursErrors(quietHours)
  const isSaved = saved.enabled || areQuietHoursValid(quietHours)
  const startError = visited.start && errors.start && t('Notifications.Enter a start time')
  const endError =
    errors.end &&
    (visited.end || (visited.start && errors.end === 'same')) &&
    t(
      errors.end === 'same'
        ? 'Notifications.Enter a different end time'
        : 'Notifications.Enter an end time',
    )

  const change = (changes: Partial<QuietHours>) => {
    const next = { ...quietHours, ...changes }
    setDraft(next)
    if (areQuietHoursValid(next)) {
      saveLater(next)
    } else {
      saveLater.cancel()
    }
  }

  const toggle = (enabled: boolean) => {
    setVisited({ start: false, end: false })
    if (enabled) {
      change({ enabled })
      saveLater.flush()
      return
    }
    saveLater.cancel()
    setDraft(null)
    if (saved.enabled) {
      const next = { ...quietHours, enabled }
      onSave(areQuietHoursValid(next) ? next : { ...saved, enabled })
    }
  }

  const leave = (field: 'start' | 'end') => {
    setVisited((current) => ({ ...current, [field]: true }))
    saveLater.flush()
  }

  return (
    <>
      <PreferenceSwitch
        label={t('Notifications.Quiet hours')}
        description={t('Notifications.Quiet hours description') || ''}
        on={quietHours.enabled}
        onChange={toggle}
      />
      {quietHours.enabled && (
        <div className='flex flex-col gap-3'>
          {!isSaved && (
            <p className='text-sm leading-5 text-tertiaryNeutral dark:text-tertiaryNeutralDark'>
              {t('Notifications.Quiet hours not saved')}
            </p>
          )}
          <div className='flex max-w-md flex-col gap-4 sm:flex-row'>
            <TextInput
              id={startId}
              type='time'
              className='dark:[color-scheme:dark]'
              label={t('Notifications.Start time') || ''}
              value={quietHours.start}
              error={Boolean(startError)}
              helper={startError || undefined}
              aria-invalid={Boolean(startError)}
              aria-describedby={startError ? `${startId}-helper` : undefined}
              onChange={(event) => change({ start: event.target.value })}
              onBlur={() => leave('start')}
            />
            <TextInput
              id={endId}
              type='time'
              className='dark:[color-scheme:dark]'
              label={t('Notifications.End time') || ''}
              value={quietHours.end}
              error={Boolean(endError)}
              helper={endError || undefined}
              aria-invalid={Boolean(endError)}
              aria-describedby={endError ? `${endId}-helper` : undefined}
              onChange={(event) => change({ end: event.target.value })}
              onBlur={() => leave('end')}
            />
          </div>
        </div>
      )}
    </>
  )
}

const PreferencesSkeleton: FC = () => {
  const { t } = useTranslation()

  return (
    <div
      role='status'
      aria-busy='true'
      aria-label={t('Common.Loading') || ''}
      className='flex flex-col gap-8'
    >
      {Array.from({ length: SKELETON_GROUPS }).map((_, group) => (
        <div key={group} className='flex flex-col gap-3'>
          <Skeleton className='mb-3 w-40' />
          {['w-16', 'w-32'].map((width) => (
            <div key={width} className='flex items-center gap-3'>
              <Skeleton variant='circular' className='h-6 w-11' />
              <Skeleton className={width} />
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

const refreshUser = async (dispatch: Dispatch) => {
  try {
    const data = (await getUserInfo())?.data
    if (!data) {
      return
    }
    dispatch.user.update({
      default_device: data.default_device,
      name: data.name,
      username: data.username,
      mainextension: data.endpoints?.mainextension?.[0]?.id || '',
      mainPresence: data.mainPresence,
      endpoints: data.endpoints,
      profile: data.profile,
      avatar: data.settings?.avatar,
      settings: data.settings,
      recallOnBusy: data.recallOnBusy,
      lkhash: data.lkhash,
      call_summary_enabled: data.call_summary_enabled === true,
      urlOpened: false,
      feature_codes: store.getState().user.feature_codes,
    })
  } catch (error) {
    return
  }
}

export const Notifications = () => {
  const { t } = useTranslation()
  const dispatch = useDispatch<Dispatch>()
  const isCallSummaryEnabled = useSelector(
    (state: RootState) => state.user.call_summary_enabled === true,
  )
  const preferences = useSelector((state: RootState) => state.notifications.preferences)
  const [status, setStatus] = useState<'loading' | PreferencesResult>('loading')
  const isMounted = useRef(true)
  const contentRef = useRef<HTMLDivElement>(null)
  const types = visibleTypes(isCallSummaryEnabled)

  const focusContent = () => contentRef.current?.focus()

  const load = useCallback(async () => {
    setStatus('loading')
    const [result] = await Promise.all([
      dispatch.notifications.loadPreferences(),
      refreshUser(dispatch),
    ])
    if (isMounted.current) {
      setStatus(result)
    }
  }, [dispatch])

  useEffect(() => {
    isMounted.current = true
    load()
    return () => {
      isMounted.current = false
    }
  }, [load])

  const change = (update: (current: NotificationPreferences) => NotificationPreferences) => {
    const current = store.getState().notifications.preferences
    if (current) {
      dispatch.notifications.savePreferences(update(current))
    }
  }

  const changeSetting = (changes: Partial<NotificationPreferences>) =>
    change((current) => ({ ...current, ...changes }))

  return (
    <div className='pb-8'>
      <div className='flex max-w-2xl flex-col gap-8'>
        <div className='flex flex-col gap-2'>
          <h2 className='text-base font-medium leading-6 text-secondaryNeutral dark:text-secondaryNeutralDark'>
            {t('Settings.Notifications')}
          </h2>
          <div className='text-sm leading-5 text-tertiaryNeutral dark:text-tertiaryNeutralDark'>
            <p>{t('Settings.Notifications description')}</p>
            <p>{t('Settings.Notifications description 2')}</p>
          </div>
        </div>

        <div ref={contentRef} tabIndex={-1} className='flex flex-col gap-8 focus:outline-none'>
          {status === 'loading' && <PreferencesSkeleton />}

          {(status === 'error' || status === 'network_error') && (
            <div className='flex flex-col items-start gap-4'>
              <InlineNotification
                type='error'
                title={t('Notifications.Cannot retrieve notification preferences')}
              >
                {getErrorDescription(status === 'network_error')}
              </InlineNotification>
              <Button
                type='button'
                variant='white'
                onClick={() => {
                  focusContent()
                  load()
                }}
              >
                {t('Notifications.Try again')}
              </Button>
            </div>
          )}

          {status === 'ready' && preferences && (
            <>
              {wantsSystemAlerts(preferences, types) && (
                <SystemAlertNotice onAnswer={focusContent} />
              )}
              {types.map((type) => {
                const { enabled, alert } = preferences.types[type]
                return (
                  <PreferenceGroup key={type} title={getNotificationTitle({ type }, t)}>
                    <PreferenceSwitch
                      label={t('Notifications.Enable')}
                      on={enabled}
                      onChange={(on) =>
                        change((current) => updateType(current, type, { enabled: on }))
                      }
                    />
                    <PreferenceSwitch
                      label={t('Notifications.System notification')}
                      on={alert}
                      disabled={!enabled}
                      onChange={(on) =>
                        change((current) => updateType(current, type, { alert: on }))
                      }
                    />
                    {type === 'missed_call' && (
                      <>
                        <PreferenceSwitch
                          label={t('Notifications.Group calls')}
                          on={preferences.missed_call_groups}
                          disabled={!enabled}
                          onChange={(on) => changeSetting({ missed_call_groups: on })}
                        />
                        <PreferenceSwitch
                          label={t('Notifications.Queue calls')}
                          on={preferences.missed_call_queues}
                          disabled={!enabled}
                          onChange={(on) => changeSetting({ missed_call_queues: on })}
                        />
                      </>
                    )}
                  </PreferenceGroup>
                )
              })}
              <PreferenceGroup title={t('Notifications.System notifications')}>
                <PreferenceSwitch
                  label={t('Notifications.Hide details')}
                  description={t('Notifications.Hide details description') || ''}
                  on={preferences.hide_details}
                  onChange={(on) => changeSetting({ hide_details: on })}
                />
                <PreferenceSwitch
                  label={t('Notifications.Mute in do not disturb')}
                  on={preferences.mute_in_dnd}
                  onChange={(on) => changeSetting({ mute_in_dnd: on })}
                />
                <QuietHoursFields
                  saved={preferences.quiet_hours}
                  onSave={(quietHours) => changeSetting({ quiet_hours: quietHours })}
                />
              </PreferenceGroup>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
