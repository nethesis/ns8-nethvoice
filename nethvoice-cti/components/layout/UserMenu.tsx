import React from 'react'
import { Menu, MenuButton, MenuItem, MenuItems } from '@headlessui/react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import {
  faArrowRightFromBracket,
  faChevronDown,
  faCircleUser,
  faMoon,
  faSun,
  faTableCells,
  faTableCellsLarge,
} from '@fortawesome/free-solid-svg-icons'
import { useTranslation } from 'react-i18next'
import { useRouter } from 'next/router'
import { useSelector } from 'react-redux'
import classNames from 'classnames'
import { RootState } from '../../store'
import type { StatusTypes } from '../../theme/Types'
import { setDensity } from '../../lib/density'
import { setTheme } from '../../lib/darkTheme'
import { Avatar } from '../common'
import { CustomThemedTooltip } from '../common/CustomThemedTooltip'
import { PresenceMenu } from './PresenceMenu'
import { DeviceMenu } from './DeviceMenu'

interface UserMenuProps {
  name: string
  mainextension: string
  mainPresence: string
  avatarSrc?: string
  profile: any
  phoneLinkData: any[]
  operatorsStore: any
  theme: string
  mainDeviceType: string
  noMobileListDevice: any[]
  setPresence: (presence: string) => void
  setForwardPresence: (number: string) => void
  setMainDeviceId: (device: any) => void
  disconnectionFunction: () => void
}

interface UserMenuActionProps {
  icon: IconDefinition
  label: string
  onClick: () => void
}

const UserMenuAction: React.FC<UserMenuActionProps> = ({ icon, label, onClick }) => (
  <MenuItem>
    {({ focus }) => (
      <button
        type='button'
        onClick={onClick}
        className={classNames(
          'flex w-full cursor-pointer items-center px-4 py-2 text-left text-sm',
          focus
            ? 'bg-gray-200 text-gray-900 dark:bg-gray-700 dark:text-gray-50'
            : 'text-dropdownText dark:text-dropdownTextDark',
        )}
      >
        <FontAwesomeIcon icon={icon} className='mr-2 h-5 w-5 shrink-0' aria-hidden='true' />
        {label}
      </button>
    )}
  </MenuItem>
)

const UserMenuDivider = () => (
  <hr className='my-1 border-layoutDivider dark:border-layoutDividerDark' />
)

export const UserMenu: React.FC<UserMenuProps> = ({
  name,
  mainextension,
  mainPresence,
  avatarSrc,
  profile,
  phoneLinkData,
  operatorsStore,
  theme,
  mainDeviceType,
  noMobileListDevice,
  setPresence,
  setForwardPresence,
  setMainDeviceId,
  disconnectionFunction,
}) => {
  const { t } = useTranslation()
  const router = useRouter()
  const { isCompact } = useSelector((state: RootState) => state.density)
  const { username } = useSelector((state: RootState) => state.authentication)

  const isDarkTheme = () =>
    theme === 'dark' ||
    (theme === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches)

  return (
    <Menu as='div' className='relative -mr-2.5'>
      {({ open }) => (
        <>
          <MenuButton
            className='flex rounded-full p-2.5 text-gray-700 transition-colors duration-200 hover:bg-gray-100 hover:text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-primaryLight dark:text-gray-200 dark:hover:bg-gray-800 dark:hover:text-gray-50 dark:focus-visible:ring-primaryDark'
            data-tooltip-id={open ? undefined : 'tooltip-user-menu'}
            data-tooltip-content={t('TopBar.Account') || ''}
          >
            <span className='sr-only'>{t('TopBar.Open user menu')}</span>
            <span className='flex items-center gap-2'>
              <Avatar
                size='small'
                rounded='full'
                placeholderType='person'
                src={avatarSrc}
                // the user store gets every presence update, the operators one may miss those before it loads
                status={mainPresence as StatusTypes}
              />
              <FontAwesomeIcon
                icon={faChevronDown}
                className='h-3 w-3 shrink-0'
                aria-hidden='true'
              />
            </span>
          </MenuButton>
          {!open && (
            <CustomThemedTooltip
              id='tooltip-user-menu'
              place='bottom'
              openEvents={{ mouseenter: true }}
            />
          )}

          <MenuItems className='absolute right-0 z-10 mt-2.5 w-max min-w-40 max-w-xs origin-top-right whitespace-nowrap rounded-md bg-white py-2 shadow-lg ring-1 ring-gray-200 focus:outline-none dark:bg-gray-950 dark:ring-gray-700'>
            <div className='px-4 py-2 text-sm'>
              <div className='flex flex-col gap-1'>
                <div className='truncate font-medium text-gray-900 dark:text-gray-100'>{name}</div>
                {mainextension && (
                  <div className='mb-1 text-gray-500 dark:text-gray-400'>{mainextension}</div>
                )}
              </div>
            </div>

            <UserMenuDivider />

            <PresenceMenu
              mainPresence={mainPresence}
              profile={profile}
              setPresence={setPresence}
              setForwardPresence={setForwardPresence}
            />

            <DeviceMenu
              mainDeviceType={mainDeviceType}
              noMobileListDevice={noMobileListDevice}
              profile={profile}
              phoneLinkData={phoneLinkData}
              operatorsStore={operatorsStore}
              setMainDeviceId={setMainDeviceId}
            />

            <UserMenuDivider />

            <UserMenuAction
              icon={faCircleUser}
              label={t('TopBar.Account settings')}
              onClick={() => router.push({ pathname: '/settings', query: { section: 'Account' } })}
            />

            <UserMenuAction
              icon={isCompact ? faTableCellsLarge : faTableCells}
              label={
                isCompact ? t('TopBar.Switch to standard view') : t('TopBar.Switch to compact view')
              }
              onClick={() => setDensity(isCompact ? 'standard' : 'compact', username)}
            />

            <UserMenuAction
              icon={isDarkTheme() ? faSun : faMoon}
              label={
                isDarkTheme() ? t('TopBar.Switch to light theme') : t('TopBar.Switch to dark theme')
              }
              onClick={() => setTheme(isDarkTheme() ? 'light' : 'dark', username)}
            />

            <UserMenuDivider />

            <UserMenuAction
              icon={faArrowRightFromBracket}
              label={t('TopBar.Sign out')}
              onClick={disconnectionFunction}
            />
          </MenuItems>
        </>
      )}
    </Menu>
  )
}
