import { type FormEvent, useState } from 'react'
import { type Destination, navigate, routeHash, signupHash } from '../../../app/navigation'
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
  const back = routeHash({ page: 'match', section: next })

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
      subtitle="Log in to predict overs and climb the leaderboard. Watching the match never needs an account."
      backHref={back}
      footer={
        <>
          New to Krickbuzz?{' '}
          <a href={signupHash(next)} className="font-medium text-emerald-400 hover:text-emerald-300">
            Sign up
          </a>
        </>
      }
    >
      {state.status === 'authenticated' && !submitting ? (
        <p className="text-sm text-slate-300">
          You are logged in as <span className="font-medium text-slate-100">{state.user.name}</span>.{' '}
          <a href={back} className="font-medium text-emerald-400 hover:text-emerald-300">
            Continue
          </a>
        </p>
      ) : (
        <form noValidate onSubmit={onSubmit} aria-label="Log in" className="flex flex-col gap-4">
          {formError && <FormAlert>{formError}</FormAlert>}
          <TextField label="Email" name="email" type="email" autoComplete="email" value={values.email} onChange={update('email')} error={errors.email} disabled={submitting} />
          <PasswordField label="Password" name="password" autoComplete="current-password" value={values.password} onChange={update('password')} error={errors.password} disabled={submitting} />
          <SubmitButton busy={submitting} busyLabel="Logging in…">
            Log in
          </SubmitButton>
        </form>
      )}
    </AuthPageShell>
  )
}
