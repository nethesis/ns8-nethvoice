// Copyright (C) 2025 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { FC } from 'react'
import classNames from 'classnames'
import { IconDefinition } from '@fortawesome/fontawesome-svg-core'

// AI spark in one color, as a Font Awesome icon: same size and color of the
// other icons where they sit together, such as in menus
export const faAiSpark = {
  prefix: 'fas',
  iconName: 'ai-spark',
  icon: [
    16,
    16,
    [],
    '',
    'M2.66667 1.33333C3 1.33333 3.66667 3 3.66667 3C3.66667 3 5.33333 3.66667 5.33333 4C5.33333 4.33333 3.66667 5 3.66667 5C3.66667 5 3 6.66667 2.66667 6.66667C2.33333 6.66667 1.66667 5 1.66667 5C1.66667 5 0 4.33333 0 4C0 3.66667 1.66667 3 1.66667 3C1.66667 3 2.33333 1.33333 2.66667 1.33333ZM10 2C10.7333 2 12.2667 5.73333 12.2667 5.73333C12.2667 5.73333 16 7.26667 16 8C16 8.73333 12.2667 10.2667 12.2667 10.2667C12.2667 10.2667 10.7333 14 10 14C9.26667 14 7.73333 10.2667 7.73333 10.2667C7.73333 10.2667 4 8.73333 4 8C4 7.26667 7.73333 5.73333 7.73333 5.73333C7.73333 5.73333 9.26667 2 10 2ZM4.06667 11.9333C4.06667 11.9333 3.6 10.6667 3.33333 10.6667C3.06667 10.6667 2.6 11.9333 2.6 11.9333C2.6 11.9333 1.33333 12.4 1.33333 12.6667C1.33333 12.9333 2.6 13.4 2.6 13.4C2.6 13.4 3.06667 14.6667 3.33333 14.6667C3.6 14.6667 4.06667 13.4 4.06667 13.4C4.06667 13.4 5.33333 12.9333 5.33333 12.6667C5.33333 12.4 4.06667 11.9333 4.06667 11.9333Z',
  ],
} as unknown as IconDefinition

interface AiSparkIconProps {
  className?: string
  animate?: boolean
}

// AI spark of the Nebula Design System, with its light and dark gradients
export const AiSparkIcon: FC<AiSparkIconProps> = ({ className = 'w-4 h-4', animate = false }) => (
  <span
    className={classNames('inline-flex shrink-0', className, { 'animate-pulse': animate })}
    aria-hidden='true'
  >
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src='/ai_spark.svg' alt='' width={16} height={16} className='h-full w-full dark:hidden' />
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img
      src='/ai_spark_dark.svg'
      alt=''
      width={16}
      height={16}
      className='hidden h-full w-full dark:block'
    />
  </span>
)
