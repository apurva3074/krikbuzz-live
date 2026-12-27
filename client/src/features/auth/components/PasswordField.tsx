import { useId, useState } from 'react'

export interface PasswordFieldProps {
  label: string
  name: string
  value: string
  onChange: (value: string) => void
  error?: string
  autoComplete: 'current-password' | 'new-password'
  disabled?: boolean
  hint?: string
}

/** A password input with a show/hide toggle and an inline error. */
export function PasswordField({ label, name, value, onChange, error, autoComplete, disabled, hint }: PasswordFieldProps) {
  const id = useId()
  const [visible, setVisible] = useState(false)
  const errorId = `${id}-error`
  const hintId = `${id}-hint`
  const describedBy = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-secondary font-semibold text-kb-ink max-sm:text-[15px] max-sm:font-bold">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          name={name}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete={autoComplete}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`h-12 w-full rounded-md border-2 bg-white max-sm:h-[52px] max-sm:border-[1.5px] max-sm:text-[16px] px-4 pr-16 text-body text-kb-ink placeholder:text-kb-sub2/70 hover:border-kb-line3 focus-visible:border-kb-green focus-visible:outline-3 focus-visible:outline-offset-0 focus-visible:outline-kb-green/20 disabled:opacity-60 ${error ? 'border-kb-red' : 'border-kb-rule'}`}
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-pressed={visible}
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          className="absolute inset-y-1.5 right-1.5 rounded-md px-3 text-label font-semibold max-sm:inset-y-1 max-sm:right-1 max-sm:px-3.5 max-sm:text-secondary max-sm:font-bold text-kb-green hover:bg-kb-hover hover:text-kb-green-dark focus-visible:outline-2 focus-visible:outline-kb-green"
        >
          {visible ? 'Hide' : 'Show'}
        </button>
      </div>
      {hint && !error && (
        <p id={hintId} className="text-label text-kb-sub2">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="text-label font-medium text-kb-red-text">
          {error}
        </p>
      )}
    </div>
  )
}
