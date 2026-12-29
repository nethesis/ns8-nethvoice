// Copyright (C) 2025 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import React, { useRef } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPhone, faDownLeftAndUpRightToCenter, faXmark } from '@fortawesome/free-solid-svg-icons'
import { useTranslation } from 'react-i18next'
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from '@headlessui/react'
import { Button } from '../common'
import { CustomThemedTooltip } from '../common/CustomThemedTooltip'
import { useRegisterModal } from '../../hooks/useOpenModals'
import { useTheme } from '../../theme/Context'
import { VideoSource, VideoSourceGate } from '../../hooks/useVideoSources'
import { capitalizeFirstLetter } from '../../utils/stringUtils'
import { VideoSourceView } from './VideoSourceView'

interface ExpandedVideoViewProps {
  source: VideoSource
  hasFailedImage: boolean
  onClose: () => void
  onImageError: (sourceId: string) => void
  onUnlockSource: (source: VideoSource, gate?: VideoSourceGate) => void
  onCallSource: (source: VideoSource) => void
}

export const ExpandedVideoView: React.FC<ExpandedVideoViewProps> = ({
  source,
  hasFailedImage,
  onClose,
  onImageError,
  onUnlockSource,
  onCallSource,
}) => {
  const { t } = useTranslation()
  const { modal: modalTheme } = useTheme().theme
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  useRegisterModal(true)
  const title = capitalizeFirstLetter(source?.description) || t('Streaming.Video source')

  const handleCallSource = (callSource: VideoSource) => {
    onClose()
    onCallSource(callSource)
  }

  return (
    <Dialog open onClose={onClose} initialFocus={closeButtonRef} className='relative z-50'>
      <DialogBackdrop className={modalTheme.background.base} />
      <div className='fixed inset-0 flex items-center justify-center'>
        <DialogPanel
          className='relative bg-elevationL3 dark:bg-elevationL3Dark rounded-3xl shadow-lg max-w-5xl w-full mx-4 md:mx-0'
          style={{ maxHeight: '80vh', display: 'flex', flexDirection: 'column' }}
        >
          <div className='py-1 pl-6 pr-2 flex items-center gap-4 font-medium text-base text-secondaryNeutral dark:text-secondaryNeutralDark'>
            <DialogTitle as='h2' className='min-w-0 flex-1 truncate'>
              {title}
            </DialogTitle>
            {source?.mainExtension && (
              <div className='flex items-center gap-1 shrink-0'>
                <FontAwesomeIcon icon={faPhone} className='w-4 h-4 mr-2' aria-hidden='true' />
                <span>{source.mainExtension}</span>
              </div>
            )}
            <Button
              ref={closeButtonRef}
              type='button'
              variant='ghost'
              size='small'
              iconOnly
              onClick={onClose}
              aria-label={t('Common.Close') || undefined}
              data-tooltip-id='expanded-video-close-tooltip'
              data-tooltip-content={t('Common.Close')}
              className='shrink-0 !text-secondaryNeutral dark:!text-secondaryNeutralDark'
            >
              <FontAwesomeIcon icon={faXmark} className='h-5 w-5' aria-hidden='true' />
            </Button>
            <CustomThemedTooltip id='expanded-video-close-tooltip' />
          </div>

          <VideoSourceView
            source={source}
            variant='expanded'
            className='mx-auto bg-elevationL2Invert dark:bg-elevationL2InvertDark rounded-3xl overflow-hidden group'
            hasFailedImage={hasFailedImage}
            onImageError={onImageError}
            onUnlockSource={onUnlockSource}
            onCallSource={handleCallSource}
            sizeAction={{
              icon: faDownLeftAndUpRightToCenter,
              label: t('Tooltip.Collapse'),
              tooltip: t('Tooltip.Collapse'),
              onClick: onClose,
            }}
          />
        </DialogPanel>
      </div>
    </Dialog>
  )
}
