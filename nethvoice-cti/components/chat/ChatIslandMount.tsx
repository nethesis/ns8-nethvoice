// Copyright (C) 2026 Nethesis S.r.l.
// SPDX-License-Identifier: AGPL-3.0-or-later

import '@nethesis/chat-island/dist/index.css'
import dynamic from 'next/dynamic'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSelector } from 'react-redux'
import { RootState, store } from '../../store'
import { callPhoneNumber, isNethlinkOnline } from '../../lib/utils'
import { ChatToast, type ChatNotice } from './ChatToast'

const ChatIsland = dynamic(() => import('@nethesis/chat-island').then((mod) => mod.ChatIsland), {
  ssr: false,
})

/** The chat windows are in NethLink: it runs, and the person did not move them here. */
const chatInNethlink = () => isNethlinkOnline() && store.getState().chat.host !== 'cti'

/** Open the chat with an operator or a group address; in NethLink when the chat is there. */
// With a search, the island opens the chat on it, at that message.
export const openChatWith = (username: string, search?: { query: string; id?: string }) => {
  if (chatInNethlink()) window.location.href = `nethlink://chat?to=${encodeURIComponent(username)}`
  else window.dispatchEvent(new CustomEvent('chat-island-open', { detail: { username, search } }))
}

export const newChat = () => {
  if (chatInNethlink()) window.location.href = 'nethlink://chat'
  else window.dispatchEvent(new CustomEvent('chat-island-new'))
}

/** With NethLink running the chat windows live there, unless the person moved them here. */
export const useChatInNethlink = () => useSelector((state: RootState) => isNethlinkOnline() && state.chat.host !== 'cti')

/** Chat switched on for this NethVoice (window.CONFIG). */
export const chatEnabled = () => typeof window !== 'undefined' && String((window as any).CONFIG?.CHAT_ENABLED) === 'true'

/** Chat on and allowed by the CTI profile. */
export const useChatAllowed = () =>
  useSelector((state: RootState) => chatEnabled() && !!(state.user as any)?.profile?.macro_permissions?.nethvoice_cti?.permissions?.chat?.value)

/** Whether I can chat with a colleague: the chat allowed to me and in their profile too (everyone while the chat server has not said). */
export const useCanChatWith = () => {
  const allowed = useChatAllowed()
  const chatUsers = useSelector((state: RootState) => state.chat.chatUsers)
  const set = useMemo(() => (chatUsers ? new Set(chatUsers) : null), [chatUsers])
  return useCallback((username?: string): username is string => allowed && !!username && (!set || set.has(username)), [allowed, set])
}

const MOVE_TO_NETHLINK = { host: 'nethlink' as const, label: 'NethLink' }

export function ChatIslandMount() {
  const allowed = useChatAllowed()
  const inNethlink = useChatInNethlink()
  const nethlink = useSelector(() => isNethlinkOnline())
  const auth = useSelector((state: RootState) => state.authentication)
  const currentUser = useSelector((state: RootState) => state.user)
  // only the fields used for the contacts, not the whole operators slice
  const operators = useSelector((state: RootState) => state.operators.operators)
  const avatars = useSelector((state: RootState) => state.operators.avatars)
  const extensions = useSelector((state: RootState) => state.operators.extensions)

  const config = useMemo(() => {
    if (!auth.token || !currentUser.username) return ''
    // @ts-ignore
    return btoa(`${window.CONFIG.API_ENDPOINT}:${currentUser.username}:${auth.token}`)
  }, [auth.token, currentUser.username])

  const [ready, setReady] = useState(false)
  const [notice, setNotice] = useState<ChatNotice | null>(null)
  const closeNotice = useCallback(() => setNotice(null), [])
  useEffect(() => {
    const on = (name: string, fn: (detail: any) => void) => {
      const handler = (e: Event) => fn((e as CustomEvent).detail)
      window.addEventListener(name, handler)
      return () => window.removeEventListener(name, handler)
    }
    const offs = [
      on('chat-island-status', (d) => {
        store.dispatch.chat.setStatus(d.status)
        setReady(true)
      }),
      on('chat-island-unread', (d) => store.dispatch.chat.setUnread(d.total)),
      on('chat-island-conversations', (d) => store.dispatch.chat.setConversations(d)),
      on('chat-island-call', (d) => d?.number && callPhoneNumber(d.number)),
      on('chat-island-chat-users', (d) => Array.isArray(d?.users) && store.dispatch.chat.setChatUsers(d.users)),
      on('chat-island-host', (d) => (d?.host === 'cti' || d?.host === 'nethlink') && store.dispatch.chat.setHost(d.host)),
      // Messages from the same conversation add up in one toast.
      on('chat-island-notify', (d) => d?.body && setNotice((n) => ({ ...d, count: n && n.peer === d.peer ? n.count + 1 : 1 }))),
    ]
    return () => offs.forEach((off) => off())
  }, [])

  // Operators for the island: names, avatars, presence, number, registered devices (loaded here, client side only).
  // Realtime events change the operators several times per second: send the contacts at most once per second.
  const contactsSourceRef = useRef({ operators, avatars, extensions, username: currentUser.username })
  contactsSourceRef.current = { operators, avatars, extensions, username: currentUser.username }
  const contactsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const contactsSentAtRef = useRef(0)
  useEffect(() => {
    const sendContacts = () => {
      contactsTimerRef.current = null
      contactsSentAtRef.current = Date.now()
      import('@nethesis/chat-island').then(({ contactsFromOperators }) => {
        const source = contactsSourceRef.current
        const contacts = contactsFromOperators(source.operators as any, source.avatars as any, source.username, source.extensions as any)
        if (contacts.length) {
          window.dispatchEvent(new CustomEvent('chat-island-contacts', { detail: { contacts } }))
        }
      })
    }
    if (contactsTimerRef.current) return
    const wait = contactsSentAtRef.current + 1000 - Date.now()
    if (wait <= 0) sendContacts()
    else contactsTimerRef.current = setTimeout(sendContacts, wait)
    // resent once the island is up
  }, [operators, avatars, extensions, currentUser.username, ready])
  useEffect(() => () => {
    if (contactsTimerRef.current) clearTimeout(contactsTimerRef.current)
  }, [])

  if (!config || !allowed) return null
  // NethLink shows the chats unless they were moved here; then the CTI keeps a hidden island for its list (read state follows NethLink).
  return (
    <>
      <ChatIsland
        dataConfig={config}
        headless={inNethlink}
        serviceWorker='/chat-island-sw.js'
        newChatButton={false}
        maxHeads={5}
        notifications='auto'
        pinnable
        moveTo={nethlink ? MOVE_TO_NETHLINK : undefined}
      />
      {!inNethlink && (
        <div className='fixed top-6 right-9 z-50'>
          <ChatToast notice={notice} onOpen={openChatWith} onClose={closeNotice} />
        </div>
      )}
    </>
  )
}
