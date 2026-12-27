import { useEffect, useState } from 'react'
import { PREVIEW_LENGTH, type RangeLabel } from './previewMatch'

const STEP_MS = 5000

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Plays the preview script: one delivery every five seconds, a longer pause
 * after the last one, then back to the start (and the picks are cleared).
 * It starts paused when the visitor prefers reduced motion.
 */
export function usePreviewMatch() {
  const [n, setN] = useState(0)
  const [paused, setPaused] = useState(prefersReducedMotion)
  const [picks, setPicks] = useState<Partial<Record<number, RangeLabel>>>({})

  useEffect(() => {
    if (paused) return
    const atEnd = n >= PREVIEW_LENGTH
    const timer = window.setTimeout(
      () => {
        if (atEnd) {
          setN(0)
          setPicks({})
        } else {
          setN(n + 1)
        }
      },
      atEnd ? STEP_MS * 2 : STEP_MS,
    )
    return () => window.clearTimeout(timer)
  }, [n, paused])

  return {
    n,
    paused,
    togglePaused: () => setPaused((p) => !p),
    picks,
    pick: (over: number, label: RangeLabel) => setPicks((p) => ({ ...p, [over]: label })),
  }
}
