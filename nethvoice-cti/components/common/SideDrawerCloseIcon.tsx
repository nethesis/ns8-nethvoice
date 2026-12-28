// Copyright (C) 2024 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 *
 * It can be used to render side drawer close icon.
 *
 *
 */

import { FC, ComponentProps } from 'react'
import classNames from 'classnames'
import { useTheme } from '../../theme/Context'
import { closeSideDrawer } from '../../lib/utils'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faXmark } from '@fortawesome/free-solid-svg-icons'
import { Button } from './Button'
import { useTranslation } from 'react-i18next'

export interface SideDrawerCloseIconProps extends ComponentProps<'div'> {}

export const SideDrawerCloseIcon: FC<SideDrawerCloseIconProps> = ({ className }): JSX.Element => {
  const { t } = useTranslation()
  const { sideDrawerCloseIcon: theme } = useTheme().theme
  return (
    <Button variant='ghost' onClick={() => closeSideDrawer()}>
      <FontAwesomeIcon
        className={classNames(theme.base, className)}
        icon={faXmark}
        aria-hidden='true'
      />
      <span className='sr-only'>{t('Common.Close')}</span>
    </Button>
  )
}
SideDrawerCloseIcon.displayName = 'SideDrawerCloseIcon'
