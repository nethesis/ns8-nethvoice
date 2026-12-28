// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { FC } from 'react'
import { useSelector } from 'react-redux'
import { useTranslation } from 'react-i18next'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faBell } from '@fortawesome/free-solid-svg-icons'
import { openNotificationsDrawer } from '../../lib/notificationActions'
import { counterText } from '../../lib/notificationCenter'
import type { RootState } from '../../store'
import { CustomThemedTooltip } from '../common/CustomThemedTooltip'

export const NotificationBell: FC = () => {
  const { t } = useTranslation()
  const unreadCount = useSelector((state: RootState) => state.notifications.unreadCount)
  const counter = counterText(unreadCount)

  return (
    <>
      <button
        type='button'
        aria-haspopup='dialog'
        className='relative flex rounded-full p-2 text-gray-700 transition-colors duration-200 hover:bg-gray-100 hover:text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-primaryLight dark:text-gray-200 dark:hover:bg-gray-800 dark:hover:text-gray-50 dark:focus-visible:ring-primaryDark'
        data-tooltip-id='tooltip-notifications'
        data-tooltip-content={t('Notifications.Notifications') || ''}
        onClick={openNotificationsDrawer}
      >
        <FontAwesomeIcon icon={faBell} className='h-6 w-6' aria-hidden='true' />
        <span className='sr-only'>
          {t('Notifications.Notifications')}
          {counter && `, ${t('Notifications.{{count}} unread', { count: unreadCount })}`}
        </span>
        {counter && (
          <span
            className='absolute right-0 top-0 flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-600 px-1 text-xs font-medium text-white ring-2 ring-topbar dark:bg-rose-700 dark:ring-topbarDark'
            aria-hidden='true'
          >
            {counter}
          </span>
        )}
      </button>
      <CustomThemedTooltip id='tooltip-notifications' place='bottom' />
    </>
  )
}
