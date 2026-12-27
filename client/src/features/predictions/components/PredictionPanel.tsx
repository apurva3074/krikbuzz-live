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

/** A bucket as shown: "0-5" → "0–5". */
const shownBucket = (bucket: Bucket) => bucket.replace('-', '–')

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
    <div className="flex flex-wrap gap-6 max-sm:gap-4">
      <section
        ref={sectionRef}
        id="predictions"
        aria-labelledby="predictions-title"
        className="m-[5px] flex min-w-0 flex-[1.5_1_320px] scroll-mt-24 flex-col gap-4 rounded-[10px] bg-kb-night px-[clamp(18px,2.4vw,28px)] py-[22px] text-white shadow-[0_0_0_5px_#fff] max-sm:m-0 max-sm:rounded-[14px] max-sm:border-[3px] max-sm:border-white max-sm:shadow-none max-sm:px-[18px] max-sm:py-5"
      >
        <div className="flex flex-col gap-1">
          <h3 id="predictions-title" className="text-label font-semibold text-kb-mute">
            Predict the over
          </h3>
        </div>

        {live === null ? (
          <p className="text-label text-kb-mute">Predictions open once the live score is loaded.</p>
        ) : target === null ? (
          <p className="text-label text-kb-mute">Predictions reopen when the next innings begins.</p>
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
          <p role="status" className="flex flex-wrap items-center gap-2 rounded-md border-2 border-kb-yellow px-3 py-2 text-label text-kb-yellow">
            <span aria-hidden="true">🔒</span>
            <span>
              Locked: {overLabel(inProgress)} is being bowled. You picked <strong>{lockedPrediction.bucket}</strong>.
            </span>
          </p>
        )}

        {userId !== null && history.length > 0 && <PredictionHistory predictions={history} />}
        {userId !== null && mine.error !== null && !mine.loaded && (
          <p role="alert" className="text-label text-[#ff8a9b]">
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
    <div className="flex flex-col gap-4">
      <div>
        <p className="font-display text-card-title leading-[1.05] font-bold text-kb-yellow">
          How many runs off over {target.over + 1}?{target.innings === 2 && <span className="ml-2 font-body text-base font-normal text-kb-mute2">2nd innings</span>}
        </p>
        <p className="mt-1 text-base text-kb-mute2">Extras count. 10 points for the right range, 3 for the one next to it.</p>
      </div>
      <div role="group" aria-label={`Runs in ${overLabel(target).toLowerCase()}`} className="grid grid-cols-3 gap-2">
        {BUCKETS.map((bucket) => {
          const selected = prediction?.bucket === bucket
          return (
            <button
              key={bucket}
              type="button"
              aria-pressed={selected}
              aria-label={`${bucket} runs${busy && submit.bucket === bucket ? ', saving' : ''}`}
              disabled={disabled || anonymous}
              onClick={() => onPredict(bucket)}
              className={`flex min-h-16 max-sm:min-h-14 flex-col items-center justify-center rounded-md border-2 font-display text-stat leading-none font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-kb-yellow disabled:cursor-not-allowed ${
                selected ? 'border-kb-yellow bg-kb-yellow text-kb-ink' : 'border-kb-line2 bg-kb-night2 text-white enabled:hover:border-kb-yellow disabled:opacity-70'
              }`}
            >
              {shownBucket(bucket)}
              {busy && submit.bucket === bucket && <span className="mt-1 font-body text-sm font-semibold">Saving…</span>}
            </button>
          )
        })}
      </div>

      {showLoginPrompt && (
        <p className="flex flex-wrap items-center gap-x-4 gap-y-2.5 text-base text-kb-mute2">
          <span className="sr-only">Log in to make a prediction.</span>
          <a href={loginHash('/predictions')} className="inline-flex min-h-[46px] items-center rounded-md bg-kb-yellow px-[18px] font-bold text-kb-ink hover:bg-kb-yellow-hover">
            Log in to predict
          </a>
          <a href={signupHash('/predictions')} className="font-bold text-white underline underline-offset-4 hover:text-kb-yellow">
            or sign up
          </a>
        </p>
      )}
      {authStatus === 'unknown' && <p className="text-label text-kb-mute">Checking your sign-in…</p>}
      {prediction !== null && (
        <p role="status" className="text-label text-kb-yellow">
          Prediction saved: <strong>{prediction.bucket}</strong>. It locks when the over starts.
        </p>
      )}
      {submit.kind === 'error' && (
        <p role="alert" className="text-label text-[#ff8a9b]">
          {submit.message}
        </p>
      )}
    </div>
  )
}

function resultText(p: Prediction): { text: string; tone: string } {
  if (p.status === 'VOID') return { text: 'Void: the over was not bowled', tone: 'text-kb-mute' }
  if (p.status === 'PENDING') return { text: 'Awaiting result', tone: 'text-kb-mute' }
  const runs = p.actualRuns ?? 0
  return {
    text: `${runs} run${runs === 1 ? '' : 's'} · +${p.points} point${p.points === 1 ? '' : 's'}`,
    tone: p.points === 10 ? 'text-kb-online' : p.points === 3 ? 'text-kb-yellow' : 'text-kb-mute2',
  }
}

function PredictionHistory({ predictions }: { predictions: Prediction[] }) {
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-base font-semibold">Your predictions</h4>
      <ul aria-label="Your predictions" className="flex flex-col divide-y divide-kb-line text-label">
        {predictions.slice(0, 10).map((p) => {
          const result = resultText(p)
          return (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-2">
              <span className="text-kb-mute2">
                {overLabel(p)} · picked <span className="font-semibold text-white">{p.bucket}</span>
              </span>
              <span className={result.tone}>{result.text}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
