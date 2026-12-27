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
}

export function TextField({ label, name, type, value, onChange, error, autoComplete, disabled }: TextFieldProps) {
  const id = useId()
  const errorId = `${id}-error`
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-slate-200">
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
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        className={`w-full rounded-lg border bg-slate-950 px-3 py-2 text-slate-100 placeholder:text-slate-500 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-emerald-400 disabled:opacity-60 ${error ? 'border-rose-700' : 'border-slate-700'}`}
      />
      {error && (
        <p id={errorId} className="text-sm text-rose-300">
          {error}
        </p>
      )}
    </div>
  )
}
