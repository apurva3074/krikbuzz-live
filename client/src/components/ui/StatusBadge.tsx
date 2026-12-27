import type { ReactNode } from 'react'

export type StatusTone = 'neutral' | 'positive' | 'warning' | 'negative'

const TONE_CLASSES: Record<StatusTone, { badge: string; dot: string }> = {
  neutral: { badge: 'border-slate-700 bg-slate-900 text-slate-300', dot: 'bg-slate-400' },
  positive: { badge: 'border-emerald-800 bg-emerald-950 text-emerald-300', dot: 'bg-emerald-400' },
  warning: { badge: 'border-amber-800 bg-amber-950 text-amber-300', dot: 'bg-amber-400' },
  negative: { badge: 'border-rose-800 bg-rose-950 text-rose-300', dot: 'bg-rose-400' },
}

export interface StatusBadgeProps {
  tone: StatusTone
  children: ReactNode
  title?: string
  /** Just the dot: the text is kept for screen readers and shown as a tooltip. */
  compact?: boolean
}

/** A small pill with a coloured dot. The text, not the colour, carries the meaning. */
export function StatusBadge({ tone, children, title, compact = false }: StatusBadgeProps) {
  const classes = TONE_CLASSES[tone]
  if (compact) {
    return (
      <span title={title ?? (typeof children === 'string' ? children : undefined)} className="inline-flex size-6 items-center justify-center">
        <span aria-hidden="true" className={`size-2 rounded-full ${classes.dot}`} />
        <span className="sr-only">{children}</span>
      </span>
    )
  }
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm font-medium ${classes.badge}`}
    >
      <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${classes.dot}`} />
      {children}
    </span>
  )
}
