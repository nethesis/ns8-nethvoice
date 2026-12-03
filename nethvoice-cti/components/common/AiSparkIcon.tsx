// Copyright (C) 2025 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { FC } from 'react'
import classNames from 'classnames'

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
