import { type FormEvent, useState } from 'react'
import { type Destination, navigate, destinationHash, signupHash } from '../../../app/navigation'
import { authErrorMessage, type FieldErrors, type LoginField, serverFieldErrors, validateLogin } from '../auth.validation'
import { useAuth } from '../useAuth'
import { AuthPageShell } from './AuthPageShell'
import { FormAlert, SubmitButton } from './FormParts'
import { PasswordField } from './PasswordField'
import { TextField } from './TextField'

export interface LoginPageProps {
  /** Where to go after logging in. */
  next: Destination
}

export function LoginPage({ next }: LoginPageProps) {
  const { state, login } = useAuth()
  const [values, setValues] = useState<Record<LoginField, string>>({ email: '', password: '' })
  const [errors, setErrors] = useState<FieldErrors<LoginField>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const back = destinationHash(next)

  const update = (key: LoginField) => (value: string) => {
    setValues((v) => ({ ...v, [key]: value }))
    setErrors((e) => ({ ...e, [key]: undefined }))
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (submitting) return
    const found = validateLogin(values)
    setErrors(found)
    setFormError(null)
    if (Object.keys(found).length > 0) return
    setSubmitting(true)
    try {
      await login(values)
      navigate(back)
    } catch (error) {
      setErrors(serverFieldErrors(error, ['email', 'password'] as const))
      setFormError(authErrorMessage(error, 'login'))
      setSubmitting(false)
    }
  }

  return (
    <AuthPageShell
      title="Log in"
      subtitle="Use your email and password to predict overs, chat and climb the leaderboard."
      backHref={back}
      footer={
        <>
          <p>
            New here?{' '}
            <a href={signupHash(next)} className="font-semibold text-kb-green underline underline-offset-4 hover:text-kb-green-dark focus-visible:outline-2 focus-visible:outline-kb-green">
              Sign up
            </a>
          </p>
          <p className="text-kb-sub2">Watching the live match never needs an account.</p>
        </>
      }
    >
      {state.status === 'authenticated' && !submitting ? (
        <p className="text-body text-kb-sub">
          You are logged in as <span className="font-semibold text-kb-ink">{state.user.name}</span>.{' '}
          <a href={back} className="font-semibold text-kb-green underline underline-offset-4 hover:text-kb-green-dark focus-visible:outline-2 focus-visible:outline-kb-green">
            Continue
          </a>
        </p>
      ) : (
        <form noValidate onSubmit={onSubmit} aria-label="Log in" className="flex flex-col gap-5 max-sm:gap-[18px]">
          {formError && <FormAlert>{formError}</FormAlert>}
          <TextField label="Email" name="email" type="email" autoComplete="email" placeholder="you@example.com" value={values.email} onChange={update('email')} error={errors.email} disabled={submitting} />
          <PasswordField label="Password" name="password" autoComplete="current-password" value={values.password} onChange={update('password')} error={errors.password} disabled={submitting} />
          <SubmitButton busy={submitting} busyLabel="Logging in…">
            Log in
          </SubmitButton>
        </form>
      )}
    </AuthPageShell>
  )
}
