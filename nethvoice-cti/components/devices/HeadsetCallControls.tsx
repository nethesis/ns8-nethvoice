// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { FC, useEffect, useState } from 'react'
import { t } from 'i18next'
import { Button, Switch } from '../common'
import { eventDispatch } from '../../lib/hooks/eventDispatch'
import { useEventListener } from '../../lib/hooks/useEventListener'

type HeadsetStatus = {
  supported: boolean
  enabled: boolean
  devices: { name: string }[]
}

/**
 * Call controls of a USB headset (answer, end, mute, hold): the phone island does the
 * work, here the user turns them on and chooses the headset. The browser asks which
 * device to use, and only when asked from a click.
 * Shown only where the browser has WebHID (Chrome, Edge).
 */
export const HeadsetCallControls: FC = () => {
  const [headset, setHeadset] = useState<HeadsetStatus | null>(null)

  useEventListener('phone-island-headset-changed', (status: HeadsetStatus) => {
    setHeadset(status)
  })

  useEffect(() => {
    eventDispatch('phone-island-headset-status', {})
  }, [])

  if (!headset?.supported) {
    return null
  }

  const names = headset.devices.map((device) => device.name).join(', ')

  return (
    <div className='pt-8'>
      <div className='flex items-center justify-between gap-4'>
        <span className='text-secondaryNeutral dark:text-secondaryNeutralDark leading-5 text-sm font-medium'>
          {t('Devices.Headset call controls')}
        </span>
        <Switch
          on={headset.enabled}
          changed={(enabled) => eventDispatch('phone-island-headset-enabled-change', { enabled })}
        />
      </div>
      <p className='mt-2 text-sm leading-5 font-normal text-tertiaryNeutral dark:text-tertiaryNeutralDark'>
        {t('Devices.Headset call controls description')}
      </p>
      {headset.enabled && (
        <div className='mt-4 flex items-center justify-between gap-4'>
          <span className='truncate text-sm leading-5 font-normal text-secondaryNeutral dark:text-secondaryNeutralDark'>
            {names
              ? t('Devices.Headset in use', { name: names })
              : t('Devices.No headset connected')}
          </span>
          {names ? (
            <Button
              variant='white'
              className='shrink-0'
              onClick={() => eventDispatch('phone-island-headset-disconnect', {})}
            >
              {t('Devices.Disconnect headset')}
            </Button>
          ) : (
            <Button
              variant='white'
              className='shrink-0'
              onClick={() => eventDispatch('phone-island-headset-connect', {})}
            >
              {t('Devices.Connect headset')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
