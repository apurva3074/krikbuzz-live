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
}

/** A small pill with a coloured dot. The text, not the colour, carries the meaning. */
export function StatusBadge({ tone, children, title }: StatusBadgeProps) {
  const classes = TONE_CLASSES[tone]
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
