import type { ReactNode } from 'react'

export function FormAlert({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-md border border-kb-red/30 bg-kb-red/[0.06] px-3 py-2.5 text-label font-medium text-kb-red-text">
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
      className="mt-1 inline-flex min-h-[52px] max-sm:min-h-[54px] max-sm:text-[16px] items-center justify-center gap-2 rounded-md bg-kb-ink px-6 text-button-lg font-bold text-white hover:bg-kb-line focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-kb-ink disabled:cursor-wait disabled:opacity-70"
    >
      {busy && <span aria-hidden="true" className="size-4 animate-spin rounded-full border-2 border-white border-t-transparent" />}
      {busy ? busyLabel : children}
    </button>
  )
}
