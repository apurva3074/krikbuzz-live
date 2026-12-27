import { type FormEvent, useState } from 'react'
import { type Destination, loginHash, navigate, destinationHash } from '../../../app/navigation'
import { isApiError } from '../../../api/http'
import { authErrorMessage, type FieldErrors, PASSWORD_MAX_BYTES, PASSWORD_MIN_LENGTH, serverFieldErrors, type SignupField, validateSignup } from '../auth.validation'
import { useAuth } from '../useAuth'
import { AuthPageShell } from './AuthPageShell'
import { FormAlert, SubmitButton } from './FormParts'
import { PasswordField } from './PasswordField'
import { TextField } from './TextField'

export interface SignupPageProps {
  /** Where to go after signing up (the public match page by default). */
  next: Destination
}

const EMPTY: Record<SignupField, string> = { name: '', email: '', password: '', confirmPassword: '' }

export function SignupPage({ next }: SignupPageProps) {
  const { state, signup } = useAuth()
  const [values, setValues] = useState(EMPTY)
  const [errors, setErrors] = useState<FieldErrors<SignupField>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const back = destinationHash(next)

  const update = (key: SignupField) => (value: string) => {
    setValues((v) => ({ ...v, [key]: value }))
    setErrors((e) => ({ ...e, [key]: undefined }))
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (submitting) return
    const found = validateSignup(values)
    setErrors(found)
    setFormError(null)
    if (Object.keys(found).length > 0) return
    setSubmitting(true)
    try {
      await signup({ name: values.name, email: values.email, password: values.password })
      navigate(back)
    } catch (error) {
      const fieldErrors = serverFieldErrors(error, ['name', 'email', 'password'] as const)
      if (isApiError(error) && error.code === 'EMAIL_IN_USE') fieldErrors.email = 'An account with this email already exists'
      setErrors(fieldErrors)
      setFormError(authErrorMessage(error, 'signup'))
      setSubmitting(false)
    }
  }

  return (
    <AuthPageShell
      title="Create your account"
      subtitle="Sign up to predict the runs in each over and join the match chat."
      backHref={back}
      footer={
        <>
          <p>
            Already have an account?{' '}
            <a href={loginHash(next)} className="font-semibold text-kb-green underline underline-offset-4 hover:text-kb-green-dark focus-visible:outline-2 focus-visible:outline-kb-green">
              Log in
            </a>
          </p>
          <p className="text-kb-sub2">The live match stays free to watch.</p>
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
        <form noValidate onSubmit={onSubmit} aria-label="Sign up" className="flex flex-col gap-5 max-sm:gap-[18px]">
          {formError && <FormAlert>{formError}</FormAlert>}
          <TextField label="Name" name="name" type="text" autoComplete="name" value={values.name} onChange={update('name')} error={errors.name} disabled={submitting} />
          <TextField label="Email" name="email" type="email" autoComplete="email" placeholder="you@example.com" hint="This is what you log in with." value={values.email} onChange={update('email')} error={errors.email} disabled={submitting} />
          <PasswordField
            label="Password"
            name="password"
            autoComplete="new-password"
            value={values.password}
            onChange={update('password')}
            error={errors.password}
            disabled={submitting}
            hint={`At least ${PASSWORD_MIN_LENGTH} characters (at most ${PASSWORD_MAX_BYTES} bytes).`}
          />
          <PasswordField
            label="Confirm password"
            name="confirmPassword"
            autoComplete="new-password"
            value={values.confirmPassword}
            onChange={update('confirmPassword')}
            error={errors.confirmPassword}
            disabled={submitting}
          />
          <SubmitButton busy={submitting} busyLabel="Creating account…">
            Sign up
          </SubmitButton>
        </form>
      )}
    </AuthPageShell>
  )
}
