import { useEffect, useRef } from 'react'
import { loginHash, signupHash } from '../../../app/navigation'
import type { MatchExtrasProps } from '../../live-match/pages/LiveMatchPage'
import { useAuth } from '../../auth/useAuth'
import type { PredictionsApi } from '../predictions.api'
import { BUCKETS, type Bucket, type Prediction } from '../predictions.types'
import { type OverRef, overLabel, predictionWindow, sameOver } from '../predictionTarget'
import { type SubmitState, usePredictions } from '../usePredictions'
import { LeaderboardCard } from './LeaderboardCard'

export interface PredictionPanelProps extends Omit<MatchExtrasProps, 'subscribeChat'> {
  /** Scroll the panel into view (the #/predictions destination). */
  focus?: boolean
  /** Injectable for tests. */
  api?: PredictionsApi
}

/**
 * Predict the runs of the next over, see your results and the live
 * leaderboard. Visible to everyone; submitting needs an account. Reads the
 * live session's state (never a copy) and is independent of the scoreboard:
 * nothing here can affect it.
 */
export function PredictionPanel(props: PredictionPanelProps) {
  const { state } = useAuth()
  const userId = state.status === 'authenticated' ? state.user.id : null
  // A clean state per match and per user: logging in or out remounts only this
  // panel (checking a stored sign-in and being anonymous share one state).
  return <PredictionsForMatch key={`${props.match.id}|${userId ?? 'anonymous'}`} {...props} />
}

const bucketLabel: Record<Bucket, string> = { '0-5': '0–5 runs', '6-10': '6–10 runs', '11+': '11+ runs' }

function PredictionsForMatch({ match, snapshot, subscribeLeaderboard, focus = false, api }: PredictionPanelProps) {
  const { state: auth } = useAuth()
  const sectionRef = useRef<HTMLElement>(null)
  const sessionState = snapshot?.state ?? null
  const live = sessionState?.live.phase === 'live' ? sessionState.live.live : null
  const userId = auth.status === 'authenticated' ? auth.user.id : null

  // Derived from the live state on every render; the server re-checks everything.
  const preliminary = predictionWindow(live)
  const overKey = `${preliminary.target?.innings}:${preliminary.target?.over}:${preliminary.inProgress?.over ?? '-'}`
  const { leaderboard, mine, submit, predict } = usePredictions({
    matchId: match.id,
    userId,
    connection: sessionState?.connection ?? null,
    subscribeLeaderboard,
    overKey,
    api,
  })
  const { target, inProgress } = predictionWindow(live, mine.currentLoopNo)

  useEffect(() => {
    if (focus) sectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  }, [focus])

  const forOver = (ref: OverRef | null) => (ref === null ? null : (mine.predictions.find((p) => sameOver(p, ref)) ?? null))
  const targetPrediction = forOver(target)
  const lockedPrediction = forOver(inProgress)
  const history = mine.predictions.filter((p) => p !== targetPrediction && p !== lockedPrediction)

  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <section ref={sectionRef} id="predictions" aria-labelledby="predictions-title" className="flex scroll-mt-4 flex-col gap-4 rounded-xl border border-slate-800 bg-slate-900 p-5">
        <div className="flex flex-col gap-1">
          <h3 id="predictions-title" className="text-base font-semibold text-slate-100">
            Predict the over
          </h3>
          <p className="text-sm text-slate-400">How many runs (extras included) will the over produce?</p>
        </div>

        {live === null ? (
          <p className="text-sm text-slate-400">Predictions open once the live score is loaded.</p>
        ) : target === null ? (
          <p className="text-sm text-slate-400">Predictions reopen when the next innings begins.</p>
        ) : (
          <TargetOver
            target={target}
            prediction={targetPrediction}
            authStatus={auth.status}
            loaded={mine.loaded}
            submit={submit}
            onPredict={(bucket) => void predict(target, bucket)}
          />
        )}

        {lockedPrediction !== null && inProgress !== null && (
          <p role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-900 bg-amber-950/30 px-3 py-2 text-sm text-amber-200">
            <span aria-hidden="true">🔒</span>
            <span>
              Locked: {overLabel(inProgress)} is being bowled. You picked <strong>{lockedPrediction.bucket}</strong>.
            </span>
          </p>
        )}

        {userId !== null && history.length > 0 && <PredictionHistory predictions={history} />}
        {userId !== null && mine.error !== null && !mine.loaded && (
          <p role="alert" className="text-sm text-rose-300">
            Your predictions could not be loaded.
          </p>
        )}
      </section>

      <LeaderboardCard state={leaderboard} currentUserId={userId} />
    </div>
  )
}

interface TargetOverProps {
  target: OverRef
  prediction: Prediction | null
  authStatus: 'unknown' | 'anonymous' | 'authenticated'
  loaded: boolean
  submit: SubmitState
  onPredict: (bucket: Bucket) => void
}

function TargetOver({ target, prediction, authStatus, loaded, submit, onPredict }: TargetOverProps) {
  const anonymous = authStatus === 'anonymous'
  const busy = submit.kind === 'submitting'
  const disabled = busy || prediction !== null || authStatus === 'unknown' || (authStatus === 'authenticated' && !loaded)
  const showLoginPrompt = anonymous

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm font-medium text-slate-200">{overLabel(target)}</p>
      <div role="group" aria-label={`Runs in ${overLabel(target).toLowerCase()}`} className="grid grid-cols-3 gap-2">
        {BUCKETS.map((bucket) => {
          const selected = prediction?.bucket === bucket
          return (
            <button
              key={bucket}
              type="button"
              aria-pressed={selected}
              disabled={disabled || anonymous}
              onClick={() => onPredict(bucket)}
              className={`rounded-lg border px-2 py-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 disabled:cursor-not-allowed ${
                selected
                  ? 'border-emerald-500 bg-emerald-500/15 text-emerald-200'
                  : 'border-slate-700 bg-slate-950 text-slate-100 enabled:hover:border-emerald-600 enabled:hover:bg-slate-800 disabled:opacity-60'
              }`}
            >
              <span className="block text-base">{bucket}</span>
              <span className="block text-xs font-normal text-slate-400">{busy && submit.bucket === bucket ? 'Saving…' : bucketLabel[bucket]}</span>
            </button>
          )
        })}
      </div>

      {showLoginPrompt && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-300">
          <span>Log in to make a prediction.</span>
          <a href={loginHash('/predictions')} className="rounded-md bg-emerald-500 px-3 py-1 font-semibold text-slate-950 hover:bg-emerald-400">
            Log in to predict
          </a>
          <a href={signupHash('/predictions')} className="font-medium text-emerald-400 hover:text-emerald-300">
            or sign up
          </a>
        </p>
      )}
      {authStatus === 'unknown' && <p className="text-sm text-slate-400">Checking your sign-in…</p>}
      {prediction !== null && (
        <p role="status" className="text-sm text-emerald-300">
          Prediction saved: <strong>{prediction.bucket}</strong>. It locks when the over starts.
        </p>
      )}
      {submit.kind === 'error' && (
        <p role="alert" className="text-sm text-rose-300">
          {submit.message}
        </p>
      )}
    </div>
  )
}

function resultText(p: Prediction): { text: string; tone: string } {
  if (p.status === 'VOID') return { text: 'Void: the over was not bowled', tone: 'text-slate-400' }
  if (p.status === 'PENDING') return { text: 'Awaiting result', tone: 'text-slate-400' }
  const runs = p.actualRuns ?? 0
  return {
    text: `${runs} run${runs === 1 ? '' : 's'} · +${p.points} point${p.points === 1 ? '' : 's'}`,
    tone: p.points === 10 ? 'text-emerald-300' : p.points === 3 ? 'text-amber-300' : 'text-slate-300',
  }
}

function PredictionHistory({ predictions }: { predictions: Prediction[] }) {
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-sm font-semibold text-slate-200">Your predictions</h4>
      <ul aria-label="Your predictions" className="flex flex-col divide-y divide-slate-800 text-sm">
        {predictions.slice(0, 10).map((p) => {
          const result = resultText(p)
          return (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-2">
              <span className="text-slate-300">
                {overLabel(p)} · picked <span className="font-medium text-slate-100">{p.bucket}</span>
              </span>
              <span className={result.tone}>{result.text}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
