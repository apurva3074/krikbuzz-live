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
      <label htmlFor={id} className="text-secondary font-semibold text-kb-ink max-sm:text-[15px] max-sm:font-bold">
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
        className={`h-12 w-full rounded-md border-2 bg-white max-sm:h-[52px] max-sm:border-[1.5px] max-sm:text-[16px] px-4 text-body text-kb-ink placeholder:text-kb-sub2/70 hover:border-kb-line3 focus-visible:border-kb-green focus-visible:outline-3 focus-visible:outline-offset-0 focus-visible:outline-kb-green/20 disabled:opacity-60 ${error ? 'border-kb-red' : 'border-kb-rule'}`}
      />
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
