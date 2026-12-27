import { useId } from 'react'

export interface TextFieldProps {
  label: string
  name: string
  type: 'text' | 'email'
  value: string
  onChange: (value: string) => void
  error?: string
  autoComplete: string
  disabled?: boolean
  placeholder?: string
  hint?: string
}

export function TextField({ label, name, type, value, onChange, error, autoComplete, disabled, placeholder, hint }: TextFieldProps) {
  const id = useId()
  const errorId = `${id}-error`
  const hintId = `${id}-hint`
  const describedBy = [error ? errorId : null, hint && !error ? hintId : null].filter(Boolean).join(' ') || undefined
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-sm font-semibold text-slate-100">
        {label}
      </label>
      <input
        id={id}
        name={name}
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete={autoComplete}
        disabled={disabled}
        placeholder={placeholder}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={`h-12 w-full rounded-lg border bg-slate-900/80 px-4 text-base text-slate-100 placeholder:text-slate-500 hover:border-slate-600 focus-visible:border-emerald-500 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-emerald-500/40 disabled:opacity-60 ${error ? 'border-rose-700' : 'border-slate-800'}`}
      />
      {hint && !error && (
        <p id={hintId} className="text-xs text-slate-500">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="text-sm text-rose-300">
          {error}
        </p>
      )}
    </div>
  )
}
