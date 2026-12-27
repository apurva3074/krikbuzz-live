import type { ReactNode } from 'react'

export function FormAlert({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-lg border border-rose-900 bg-rose-950/40 px-3 py-2 text-sm text-rose-300">
      {children}
    </p>
  )
}

export function SubmitButton({ busy, busyLabel, children }: { busy: boolean; busyLabel: string; children: ReactNode }) {
  return (
    <button
      type="submit"
      disabled={busy}
      aria-busy={busy || undefined}
      className="mt-2 inline-flex h-13 items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 font-display text-lg font-bold tracking-wide text-slate-950 uppercase shadow-lg shadow-emerald-500/25 hover:bg-emerald-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-300 disabled:cursor-wait disabled:opacity-70"
    >
      {busy && <span aria-hidden="true" className="size-4 animate-spin rounded-full border-2 border-slate-950 border-t-transparent" />}
      {busy ? busyLabel : children}
    </button>
  )
}
