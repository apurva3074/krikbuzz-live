import { isApiError } from '../../api/http'
import { ASK_MAX_CHARS, ASK_MIN_CHARS } from './ask.api'

export const EXAMPLE_QUESTIONS = ['What is the score?', 'Who is the top scorer?', 'How many runs are needed?'] as const

export function askErrorMessage(error: unknown): string {
  if (!isApiError(error)) return 'Something went wrong. Please try again.'
  if (error.kind === 'network') return 'Could not reach the server. Check your connection and try again.'
  if (error.status === 429) {
    const seconds = error.retryAfterMs === null ? null : Math.max(1, Math.ceil(error.retryAfterMs / 1000))
    return `You're asking too quickly. Try again in ${seconds === null ? 'a few' : seconds} second${seconds === 1 ? '' : 's'}.`
  }
  switch (error.code) {
    case 'AI_UNAVAILABLE':
      return 'The assistant is unavailable right now. Please try again shortly.'
    case 'UNAUTHENTICATED':
      return 'Your session has expired. Please log in again.'
    case 'NOT_FOUND':
      return 'This match could not be found.'
    case 'VALIDATION_ERROR':
      return `Ask a question of ${ASK_MIN_CHARS} to ${ASK_MAX_CHARS} characters.`
    default:
      return error.status !== null && error.status >= 500 ? 'The server had a problem. Please try again.' : 'The question could not be asked.'
  }
}
