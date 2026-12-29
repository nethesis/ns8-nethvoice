// Copyright (C) 2025 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  faCircleArrowUp,
  faPlay,
  faEllipsisVertical,
  faCirclePlus,
  faCircleCheck,
  faCircleXmark,
  faChevronDown,
  faTrash,
} from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { t } from 'i18next'
import { Button, ConfirmationModal, Dropdown } from '../common'
import { faRecord } from '@nethesis/nethesis-solid-svg-icons'
import { Icon } from '@fortawesome/fontawesome-svg-core'
import {
  deleteVoicemailGreetingMessage,
  getVoicemailGreetingMessage,
  recordingMessage,
} from '../../services/voicemail'
import { useEffect, useState } from 'react'
import { openToast, playFileAudioBase64 } from '../../lib/utils'
import { useDispatch, useSelector } from 'react-redux'
import { useTextToSpeech } from '../../hooks/useTextToSpeech'
import { TextToSpeechMenuItem } from '../tts/TextToSpeechMenuItem'
import { Dispatch, RootState, store } from '../../store'
import { useEventListener } from '../../lib/hooks/useEventListener'

const STYLES = {
  // same colors as the table of the Nebula Design System
  tableWrapper:
    'relative overflow-hidden rounded-lg border border-gray-300 shadow-xs dark:border-gray-600',
  table: 'w-full bg-white dark:bg-gray-950',
  tableRow: 'border-t border-gray-300 dark:border-gray-600',
  tableCell:
    'px-6 py-3 gap-6 text-sm font-normal font-poppins text-gray-700 dark:text-gray-200 h-14',
  tableHeader:
    'text-left relative px-6 py-3 gap-2 bg-gray-100 dark:bg-gray-800 font-poppins font-medium text-sm text-gray-900 dark:text-gray-50',
  iconButton: 'text-emerald-700 dark:text-emerald-500 h-4 w-4',
  buttonText: 'font-poppins text-sm font-medium text-emerald-700 dark:text-emerald-500',
  ghostButton: 'gap-3 px-3 py-2',
  skeletonBase: 'animate-pulse rounded-sm bg-gray-300 dark:bg-gray-700',
}

export const Voicemail = () => {
  const [firstRender, setFirstRender] = useState(true)
  const [isLoading, setIsLoading] = useState(true)
  const [tablesData, setTablesData] = useState([
    {
      title: t('Settings.Greeting message'),
      type: 'greet',
      message: '',
    },
    {
      title: t('Settings.Busy message'),
      type: 'busy',
      message: '',
    },
    {
      title: t('Settings.Unavailable message'),
      type: 'unavail',
      message: '',
    },
  ])

  const [deleteModal, setDeleteModal] = useState({
    isOpen: false,
    typeToDelete: '',
  })

  const user = useSelector((state: RootState) => state.user)
  const tts = useTextToSpeech()
  const dispatch = useDispatch<Dispatch>()

  useEffect(() => {
    if (firstRender) {
      setFirstRender(false)
      return
    }

    // Fetch greeting message data when component mounts or type changes
    const fetchGreetingMessage = async () => {
      setIsLoading(true)
      const updatedTables = [...tablesData]
      for (let i = 0; i < updatedTables.length; i++) {
        try {
          const message = await getVoicemailGreetingMessage(updatedTables[i].type)
          updatedTables[i].message = message
        } catch (error) {
          console.error(`Error fetching ${updatedTables[i].type} greeting message:`, error)
        }
      }
      setTablesData(updatedTables)
      setIsLoading(false)
    }
    fetchGreetingMessage()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstRender])

  // types with a custom message, that a new message replaces
  const customTypes = tablesData.filter((table) => table.message).map((table) => table.type)

  const openTtsVoicemailDrawer = () => {
    store.dispatch.sideDrawer.update({
      isShown: true,
      contentType: 'showUploadVoicemail',
      config: {
        isRecorded: false,
        isTts: true,
        customTypes,
        onClose: () => {
          setFirstRender(true)
        },
      },
    })
  }

  const openUploadVoicemailDrawer = () => {
    store.dispatch.sideDrawer.update({
      isShown: true,
      contentType: 'showUploadVoicemail',
      config: {
        isRecorded: false,
        customTypes,
        onClose: () => {
          setFirstRender(true)
        },
      },
    })
  }

  const openDeleteModal = (type: string) => {
    setDeleteModal({
      isOpen: true,
      typeToDelete: type,
    })
  }

  // the type stays while the modal fades out
  const closeDeleteModal = () => {
    setDeleteModal((previous) => ({ ...previous, isOpen: false }))
  }

  const getTypeTitle = (type: string) =>
    tablesData.find((table) => table.type === type)?.title || ''

  const handleDeleteMessage = async (type: string) => {
    try {
      await deleteVoicemailGreetingMessage(type)
    } catch (error) {
      closeDeleteModal()
      openToast(
        'error',
        t('Settings.Cannot delete custom message', { type: getTypeTitle(type).toLowerCase() }),
        t('Settings.Cannot delete message'),
      )
      return
    }
    // Update the UI after deleting the message
    setTablesData((prevTables) =>
      prevTables.map((table) => (table.type === type ? { ...table, message: '' } : table)),
    )
    closeDeleteModal()
    openToast(
      'success',
      t('Settings.Custom message has been deleted', { type: getTypeTitle(type).toLowerCase() }),
      t('Settings.Message deleted'),
    )
  }

  const getVoiceMailOptionsTemplate = (type: string) => (
    <>
      <Dropdown.Item icon={faTrash} isRed onClick={() => openDeleteModal(type)}>
        <span>{t('Settings.Delete message')}</span>
      </Dropdown.Item>
    </>
  )

  // Start recording message function
  const startRecordingMessage = () => {
    recordingMessage(user?.default_device?.type)
  }

  // Show modal announcement
  useEventListener('phone-island-recording-saved', (data) => {
    if (data?.tempFileName) {
      dispatch.sideDrawer.update({
        isShown: true,
        contentType: 'showUploadVoicemail',
        config: {
          isRecorded: true,
          customTypes,
          tempFileName: data.tempFileName,
          audioFileURL: data.audioFileURL,
          onClose: () => {
            setFirstRender(true)
          },
        },
      })
    }
  })

  useEventListener('phone-island-physical-recording-saved', (data) => {
    if (data?.tempFileName) {
      dispatch.sideDrawer.update({
        isShown: true,
        contentType: 'showUploadVoicemail',
        config: {
          isRecorded: true,
          customTypes,
          tempFileName: data.tempFileName,
          onClose: () => {
            setFirstRender(true)
          },
        },
      })
      dispatch.sideDrawer.setAvoidClose(true)
    }
  })

  // Skeleton loader component for a single table
  const TableSkeleton = ({ title }: { title: string }) => (
    <div>
      <span className='rounded-t-lg bg-indigo-300 dark:bg-indigo-800 pt-1 pb-3 px-6 gap-10 text-base font-normal font-poppins text-gray-900 dark:text-gray-50'>
        {title}
      </span>
      <div className={STYLES.tableWrapper}>
        <table className={STYLES.table}>
          <thead>
            <tr>
              <th className={`${STYLES.tableHeader} w-6/12`}>
                <div className={`${STYLES.skeletonBase} h-4 w-24`}></div>
              </th>
              <th className={`${STYLES.tableHeader} w-4/12`}>
                <div className={`${STYLES.skeletonBase} h-4 w-16`}></div>
              </th>
              <th className={`${STYLES.tableHeader} w-2/12`}></th>
            </tr>
          </thead>
          <tbody>
            <tr className={STYLES.tableRow}>
              <td className={STYLES.tableCell}>
                <div className={`${STYLES.skeletonBase} h-4 w-32`}></div>
              </td>
              <td className={STYLES.tableCell}>
                <div className={`${STYLES.skeletonBase} h-4 w-24`}></div>
              </td>
              <td className={STYLES.tableCell}></td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  )

  return (
    <>
      <div className='pb-6 flex flex-col'>
        <div className='flex flex-col'>
          <div className='mb-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-4'>
            <div className='min-w-60 flex-1'>
              <h2 className='mb-2 text-xl font-medium text-gray-900 dark:text-gray-50'>
                {t('Settings.Voicemail')}
              </h2>
              <p className='text-sm text-gray-500 dark:text-gray-400'>
                {t('Settings.Voicemail description')}
              </p>
            </div>
            <div className='gap-4 flex flex-row shrink-0'>
              <Dropdown
                position='left'
                className='pb-6 sm:pb-0'
                // the drawer needs the custom messages to replace
                disabled={isLoading}
                items={
                  <>
                    <Dropdown.Item onClick={startRecordingMessage}>
                      <FontAwesomeIcon
                        icon={faRecord as Icon}
                        className='text-iconSecondaryNeutral dark:text-iconSecondaryNeutralDark'
                        aria-hidden='true'
                      />
                      <span>{t('Settings.Record message')}</span>
                    </Dropdown.Item>
                    <Dropdown.Item onClick={openUploadVoicemailDrawer}>
                      <FontAwesomeIcon
                        icon={faCircleArrowUp}
                        className='text-iconSecondaryNeutral dark:text-iconSecondaryNeutralDark'
                        aria-hidden='true'
                      />
                      <span>{t('Settings.Upload message')}</span>
                    </Dropdown.Item>
                    <TextToSpeechMenuItem tts={tts} onClick={openTtsVoicemailDrawer} />
                  </>
                }
              >
                <Button
                  variant='primary'
                  size='large'
                  className='whitespace-nowrap'
                  disabled={isLoading}
                >
                  <FontAwesomeIcon
                    icon={faCirclePlus}
                    className='mr-2 h-4 w-4'
                    aria-hidden='true'
                  />
                  {t('Settings.Create message')}
                  <FontAwesomeIcon
                    icon={faChevronDown}
                    className='ml-2 h-3 w-3'
                    aria-hidden='true'
                  />
                </Button>
              </Dropdown>
            </div>
          </div>
          <div className='flex flex-col gap-8'>
            {isLoading ? (
              // Display skeleton loaders when loading
              <>
                <TableSkeleton title={tablesData[0].title} />
                <TableSkeleton title={tablesData[1].title} />
                <TableSkeleton title={tablesData[2].title} />
              </>
            ) : (
              // Display actual data when loaded
              tablesData.map((table, index) => (
                <div key={index}>
                  <span className='rounded-t-lg bg-indigo-300 dark:bg-indigo-800 pt-1 pb-3 px-6 gap-10 text-base font-normal font-poppins text-gray-900 dark:text-gray-50'>
                    {table.title}
                  </span>
                  <div className={STYLES.tableWrapper}>
                    <table className={STYLES.table}>
                      <thead>
                        <tr>
                          <th className={`${STYLES.tableHeader} w-6/12`}>{t('Settings.Name')}</th>
                          <th className={`${STYLES.tableHeader} w-4/12`}>{t('Settings.Status')}</th>
                          <th className={`${STYLES.tableHeader} w-2/12`}></th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr className={STYLES.tableRow}>
                          <td className={STYLES.tableCell}>
                            <span>{t('Settings.Default')}</span>
                          </td>
                          <td className={STYLES.tableCell}>
                            {table.message ? (
                              <div className='flex items-center'>
                                <FontAwesomeIcon
                                  icon={faCircleXmark}
                                  className='h-4 w-4 mr-2 text-gray-700 dark:text-gray-400'
                                  aria-hidden='true'
                                />
                                <span>{t('Settings.Disabled')}</span>
                              </div>
                            ) : (
                              <div className='flex items-center'>
                                <FontAwesomeIcon
                                  icon={faCircleCheck}
                                  className='h-4 w-4 mr-2 text-iconStatusOnline dark:text-iconStatusOnlineDark'
                                  aria-hidden='true'
                                />
                                <span>{t('Settings.Enabled')}</span>
                              </div>
                            )}
                          </td>
                          <td className={`${STYLES.tableCell} w-0 whitespace-nowrap text-right`}>
                            <div className='flex items-center justify-end opacity-0'>
                              <Button variant='ghost' disabled>
                                <FontAwesomeIcon icon={faPlay} className='h-4 w-4 mr-2' />
                                {t('Settings.Play')}
                              </Button>
                              <Button variant='ghost' disabled>
                                <FontAwesomeIcon icon={faEllipsisVertical} className='h-4 w-4' />
                              </Button>
                            </div>
                          </td>
                        </tr>
                        {table.message && (
                          <tr className={STYLES.tableRow}>
                            <td className={STYLES.tableCell}>
                              <div className='flex items-center'>
                                <span>{t('Settings.Custom')}</span>
                              </div>
                            </td>
                            <td className={STYLES.tableCell}>
                              <div className='flex items-center'>
                                <FontAwesomeIcon
                                  icon={faCircleCheck}
                                  className='h-4 w-4 mr-2 text-iconStatusOnline dark:text-iconStatusOnlineDark'
                                />
                                <span>{t('Settings.Enabled')}</span>
                              </div>
                            </td>
                            <td className={`${STYLES.tableCell} w-0 whitespace-nowrap text-right`}>
                              <div className='flex items-center justify-end'>
                                <Button
                                  variant='ghost'
                                  onClick={() => playFileAudioBase64(table.message)}
                                >
                                  <FontAwesomeIcon icon={faPlay} className='h-4 w-4 mr-2' />
                                  {t('Settings.Play')}
                                </Button>
                                <Dropdown
                                  items={getVoiceMailOptionsTemplate(table.type)}
                                  position='topVoicemail'
                                >
                                  <Button variant='ghost'>
                                    <FontAwesomeIcon
                                      icon={faEllipsisVertical}
                                      className='h-4 w-4'
                                    />
                                  </Button>
                                </Dropdown>
                              </div>
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Delete confirmation modal */}
      <ConfirmationModal
        show={deleteModal.isOpen}
        onClose={closeDeleteModal}
        title={t('Settings.Delete message')}
        description={t('Settings.Delete custom message description', {
          type: getTypeTitle(deleteModal.typeToDelete).toLowerCase(),
        })}
        confirmLabel={t('Common.Delete')}
        onConfirm={() => handleDeleteMessage(deleteModal.typeToDelete)}
      />
    </>
  )
}
