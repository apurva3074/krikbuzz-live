/**
 * Match chat data for one match: history, live messages from the existing
 * session's socket (no second connection), gap recovery and sending. Match
 * state is not kept here. Mount it with a key of the match id.
 *
 * Recovery (`?after=<cursor>`, repeated while `hasMore`) runs after the
 * first page, after every new live connection (a socket replays balls, never
 * chat), and whenever the reducer detects a gap.
 */
import { useCallback, useEffect, useEffectEvent, useReducer, useState } from 'react'
import { isApiError } from '../../api/http'
import type { ChatListener } from '../live-match/hooks/liveSessionStore'
import type { ConnectionStatus } from '../live-match/live/connection'
import { type ChatApi, defaultChatApi } from './chat.api'
import { chatReducer, initialChatState } from './chatState'

export type SendState = { kind: 'idle' } | { kind: 'sending' } | { kind: 'error'; message: string }

export const RECOVERY_PAGE = 100

export function sendErrorMessage(error: unknown): string {
  if (!isApiError(error)) return 'Something went wrong. Please try again.'
  if (error.kind === 'network') return 'Could not reach the server. Check your connection and try again.'
  if (error.status === 429) {
    const seconds = error.retryAfterMs === null ? null : Math.max(1, Math.ceil(error.retryAfterMs / 1000))
    return `You're sending messages too quickly. Try again in ${seconds === null ? 'a few' : seconds} second${seconds === 1 ? '' : 's'}.`
  }
  switch (error.code) {
    case 'DUPLICATE_MESSAGE':
      return 'You just sent that message.'
    case 'MESSAGE_REJECTED':
      // The moderator's reason, written for the sender (the message was not posted).
      return `Message not posted: ${error.message}`
    case 'MODERATION_UNAVAILABLE':
      return 'Messages cannot be checked right now. Please try again shortly.'
    case 'MATCH_NOT_LIVE':
      return 'Chat is open only while the match is live.'
    case 'UNAUTHENTICATED':
      return 'Your session has expired. Please log in again.'
    case 'VALIDATION_ERROR':
      return error.message === 'Request validation failed' ? 'That message cannot be sent.' : error.message
    default:
      return error.status !== null && error.status >= 500 ? 'The server had a problem. Please try again.' : 'The message could not be sent.'
  }
}

export interface UseChatOptions {
  matchId: string
  connection: ConnectionStatus | null
  subscribeChat: (listener: ChatListener) => () => void
  api?: ChatApi
}

export function useChat({ matchId, connection, subscribeChat, api = defaultChatApi }: UseChatOptions) {
  const [state, dispatch] = useReducer(chatReducer, initialChatState)
  const [loadRequest, setLoadRequest] = useState(0)
  const [older, setOlder] = useState<{ loading: boolean; error: unknown | null }>({ loading: false, error: null })
  const [send, setSend] = useState<SendState>({ kind: 'idle' })

  const loadLatest = useEffectEvent((signal: AbortSignal) => api.page(matchId, {}, { signal }))
  useEffect(() => {
    const controller = new AbortController()
    loadLatest(controller.signal).then(
      (page) => {
        if (!controller.signal.aborted) dispatch({ type: 'loaded', page })
      },
      (error: unknown) => {
        if (!controller.signal.aborted) dispatch({ type: 'loadFailed', error })
      },
    )
    return () => controller.abort()
  }, [matchId, loadRequest])

  useEffect(() => subscribeChat((event) => dispatch({ type: 'live', message: event.message })), [subscribeChat])

  // A new object for every (re)connection that went live.
  const liveConnection = connection?.kind === 'live' ? connection : null
  const ready = state.phase === 'ready'
  const recover = useEffectEvent((signal: AbortSignal) => {
    const after = state.cursor
    return api.page(matchId, { after, limit: RECOVERY_PAGE }, { signal }).then((page) => ({ page, after }))
  })
  useEffect(() => {
    if (!ready) return
    const controller = new AbortController()
    recover(controller.signal).then(
      ({ page, after }) => {
        if (!controller.signal.aborted) dispatch({ type: 'recovered', page, after })
      },
      () => {
        // A failed recovery is retried at the next gap or reconnection; the visible messages stay.
      },
    )
    return () => controller.abort()
  }, [ready, liveConnection, state.recoveryRequests])

  const retry = useCallback(() => {
    dispatch({ type: 'loading' })
    setLoadRequest((n) => n + 1)
  }, [])

  const loadOlder = useCallback(() => {
    const oldest = state.messages[0]?.seq
    if (oldest === undefined || older.loading) return
    setOlder({ loading: true, error: null })
    const controller = new AbortController()
    api.page(matchId, { before: oldest }, { signal: controller.signal }).then(
      (page) => {
        dispatch({ type: 'older', page })
        setOlder({ loading: false, error: null })
      },
      (error: unknown) => setOlder({ loading: false, error }),
    )
  }, [api, matchId, older.loading, state.messages])

  const sendMessage = useCallback(
    async (text: string): Promise<boolean> => {
      setSend({ kind: 'sending' })
      try {
        const message = await api.send(matchId, text)
        dispatch({ type: 'live', message })
        setSend({ kind: 'idle' })
        return true
      } catch (error) {
        setSend({ kind: 'error', message: sendErrorMessage(error) })
        return false
      }
    },
    [api, matchId],
  )

  return { state, older, send, retry, loadOlder, sendMessage }
}
