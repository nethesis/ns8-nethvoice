// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { FC, useEffect, useRef, useState } from 'react'
import { useSelector } from 'react-redux'
import { useTranslation } from 'react-i18next'
import { Menu, MenuButton, MenuItems } from '@headlessui/react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import {
  faBell,
  faCircleMinus,
  faCircleNotch,
  faEllipsisVertical,
  faEnvelope,
  faEnvelopeOpen,
  faFileLines,
  faTrash,
  faVoicemail,
} from '@fortawesome/free-solid-svg-icons'
import { faAiSpark, faMissed } from '@nethesis/nethesis-solid-svg-icons'
import { formatDistanceStrict, isSameDay } from 'date-fns'
import { formatDateLoc, getLocale } from '../../lib/dateTime'
import {
  copySummary,
  deleteVoicemailMessage,
  runNotificationAction,
} from '../../lib/notificationActions'
import { rowActions } from '../../lib/notificationCenter'
import type {
  NotificationAction,
  NotificationItem,
  NotificationType,
} from '../../lib/notificationCenter'
import type { RootState } from '../../store'
import { store } from '../../store'
import { useTheme } from '../../theme/Context'
import { Button, ConfirmationModal, Dropdown, InlineNotification } from '../common'
import {
  ACTION_LABELS,
  getContact,
  getNotificationDescription,
  getNotificationTitle,
  isKnownType,
} from './notificationTexts'

const TYPE_ICONS: Record<NotificationType, { icon: IconDefinition; className: string }> = {
  missed_call: {
    icon: faMissed as IconDefinition,
    className: 'text-iconStatusBusy dark:text-iconStatusBusyDark',
  },
  voicemail: {
    icon: faVoicemail,
    className: 'text-iconSecondaryNeutral dark:text-iconSecondaryNeutralDark',
  },
  summary_ready: {
    icon: faAiSpark as IconDefinition,
    className: 'text-iconIndigo dark:text-iconIndigoDark',
  },
  transcription_ready: {
    icon: faFileLines,
    className: 'text-iconSecondaryNeutral dark:text-iconSecondaryNeutralDark',
  },
}

const UNKNOWN_ICON = {
  icon: faBell,
  className: 'text-iconSecondaryNeutral dark:text-iconSecondaryNeutralDark',
}

const COPIED_MESSAGE_MS = 2000

interface NotificationRowProps {
  item: NotificationItem
  now: Date
  onRemove: (item: NotificationItem) => void
}

export const MENU_TOOLTIP_ID = 'tooltip-notification-menu'

export const getMenuButtonId = (id: number) => `notification-menu-${id}`

export const NotificationRow: FC<NotificationRowProps> = ({ item, now, onRemove }) => {
  const { t } = useTranslation()
  const { dropdown: dropdownTheme } = useTheme().theme
  const queues: any = useSelector((state: RootState) => state.queues.queues)
  const managedQueues: any = useSelector((state: RootState) => state.queueManagerQueues.queues)
  const [pendingAction, setPendingAction] = useState<NotificationAction | null>(null)
  const [isCopied, setIsCopied] = useState(false)
  const [isDeleteShown, setIsDeleteShown] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const cancelDeleteRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!isCopied) {
      return
    }
    const timer = setTimeout(() => setIsCopied(false), COPIED_MESSAGE_MS)
    return () => clearTimeout(timer)
  }, [isCopied])

  const { id, type, data, read } = item
  const { icon, className: iconClassName } = isKnownType(type) ? TYPE_ICONS[type] : UNKNOWN_ICON
  const actions = rowActions(item, Boolean(navigator.clipboard))
  const description = getNotificationDescription(item, t)
  const createdAt = new Date(item.created_at)

  const getTime = () => {
    if (!isSameDay(createdAt, now)) {
      return formatDateLoc(createdAt, 'HH:mm')
    }
    if (now.getTime() - createdAt.getTime() < 60000) {
      return t('Notifications.Now')
    }
    return formatDistanceStrict(createdAt, now, {
      addSuffix: true,
      locale: getLocale(),
      roundingMethod: 'floor',
    })
  }

  const getOrigin = () => {
    const number = data?.origin_number
    if (type !== 'missed_call' || !number) {
      return ''
    }
    if (data.origin === 'queue') {
      const name = queues?.[number]?.name || managedQueues?.[number]?.name || number
      return t('Notifications.Queue {{name}}', { name })
    }
    return data.origin === 'group' ? t('Notifications.Group {{name}}', { name: number }) : ''
  }

  const origin = getOrigin()

  const runAction = async (action: NotificationAction) => {
    if (pendingAction) {
      return
    }
    setPendingAction(action)
    if (action === 'copy_summary') {
      if (await copySummary(item)) {
        setIsCopied(true)
      }
    } else {
      await runNotificationAction(action, item)
    }
    setPendingAction(null)
  }

  const showDeleteConfirmation = () => {
    setDeleteError('')
    setIsDeleteShown(true)
  }

  const deleteMessage = async () => {
    setIsDeleting(true)
    setDeleteError('')
    const result = await deleteVoicemailMessage(item)
    setIsDeleting(false)

    if (result === 'missing') {
      setDeleteError(t('Notifications.The message no longer exists'))
      return
    }
    if (result === 'failed') {
      setDeleteError(t('Notifications.Unknown error description'))
      return
    }
    setIsDeleteShown(false)
    if (result === 'removed') {
      onRemove(item)
    }
  }

  return (
    <li className='flex gap-3 py-4'>
      <div className='relative flex h-6 w-6 shrink-0 items-center justify-center'>
        <FontAwesomeIcon icon={icon} className={`h-5 w-5 ${iconClassName}`} aria-hidden='true' />
      </div>
      <div className='flex min-w-0 flex-1 flex-col gap-1 text-sm'>
        <div className='flex flex-wrap items-center gap-x-2'>
          <span
            className={`text-primaryNeutral dark:text-primaryNeutralDark ${
              read ? 'font-normal' : 'font-medium'
            }`}
          >
            {getNotificationTitle(item, t)}
          </span>
          {!read && (
            <>
              <span
                className='h-2 w-2 shrink-0 rounded-full bg-primary dark:bg-primaryDark'
                aria-hidden='true'
              />
              <span className='sr-only'>{t('Notifications.Unread')}</span>
            </>
          )}
          <time
            dateTime={item.created_at}
            className='text-tertiaryNeutral dark:text-tertiaryNeutralDark'
          >
            {getTime()}
          </time>
        </div>
        {description && (
          <div className='break-words text-secondaryNeutral dark:text-secondaryNeutralDark'>
            {description}
          </div>
        )}
        {origin && (
          <div className='break-words text-tertiaryNeutral dark:text-tertiaryNeutralDark'>
            {origin}
          </div>
        )}
        {actions.length > 0 && (
          <div className='mt-2 flex flex-wrap gap-2'>
            {actions.map((action) => (
              <Button
                key={action}
                type='button'
                variant='white'
                aria-busy={pendingAction === action}
                onClick={() => runAction(action)}
              >
                {pendingAction === action && (
                  <FontAwesomeIcon
                    icon={faCircleNotch}
                    spin
                    className='mr-2 h-4 w-4'
                    aria-hidden='true'
                  />
                )}
                {action === 'copy_summary' && isCopied
                  ? t('Notifications.Copied')
                  : t(ACTION_LABELS[action])}
              </Button>
            ))}
            <span className='sr-only' role='status'>
              {isCopied && t('Notifications.Copied')}
            </span>
          </div>
        )}
      </div>
      <Menu as='div' className='relative shrink-0'>
        <MenuButton
          as={Button}
          id={getMenuButtonId(id)}
          type='button'
          variant='ghost'
          size='small'
          iconOnly
          data-tooltip-id={MENU_TOOLTIP_ID}
          data-tooltip-content={t('Notifications.More actions') || ''}
        >
          <FontAwesomeIcon icon={faEllipsisVertical} className='h-4 w-4' aria-hidden='true' />
          <span className='sr-only'>{t('Notifications.More actions')}</span>
        </MenuButton>
        <MenuItems anchor='bottom end' className={`${dropdownTheme.items.base} z-50 w-60 py-1`}>
          <Dropdown.Item
            icon={read ? faEnvelope : faEnvelopeOpen}
            onClick={() => store.dispatch.notifications.setRead({ id, read: !read })}
          >
            {read ? t('Notifications.Mark unread') : t('Notifications.Mark read')}
          </Dropdown.Item>
          <Dropdown.Item
            icon={faCircleMinus}
            onClick={() => {
              store.dispatch.notifications.remove(id)
              onRemove(item)
            }}
          >
            {t('Notifications.Remove')}
          </Dropdown.Item>
          {type === 'voicemail' && (
            <Dropdown.Item icon={faTrash} isRed onClick={showDeleteConfirmation}>
              {t('Notifications.Delete message')}
            </Dropdown.Item>
          )}
        </MenuItems>
      </Menu>
      {type === 'voicemail' && (
        <ConfirmationModal
          show={isDeleteShown}
          focus={cancelDeleteRef}
          onClose={() => !isDeleting && setIsDeleteShown(false)}
          title={t('Notifications.Delete message')}
          description={t('Notifications.The message from {{contact}} will be deleted', {
            contact: getContact(data, t),
          })}
          confirmLabel={t('Common.Delete')}
          confirmDisabled={isDeleting}
          cancelDisabled={isDeleting}
          onConfirm={deleteMessage}
        >
          {deleteError && (
            <InlineNotification type='error' title={t('Notifications.Cannot delete message')}>
              {deleteError}
            </InlineNotification>
          )}
        </ConfirmationModal>
      )}
    </li>
  )
}
