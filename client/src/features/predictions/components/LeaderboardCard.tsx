import type { LeaderboardState } from '../usePredictions'

export interface LeaderboardCardProps {
  state: LeaderboardState
  /** The signed-in user, highlighted in the list. */
  currentUserId: string | null
}

/** The match's prediction leaderboard (public): rank, name and points. Updated live. */
export function LeaderboardCard({ state, currentUserId }: LeaderboardCardProps) {
  const { board, error } = state
  return (
    <section aria-labelledby="leaderboard-title" className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900 p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h3 id="leaderboard-title" className="text-base font-semibold text-slate-100">
          Leaderboard
        </h3>
        <span className="text-xs text-slate-400">10 correct · 3 neighbouring · 0 otherwise</span>
      </div>
      {board === null ? (
        error === null ? (
          <p className="text-sm text-slate-400">Loading the leaderboard…</p>
        ) : (
          <p role="alert" className="text-sm text-rose-300">
            The leaderboard could not be loaded.
          </p>
        )
      ) : board.entries.length === 0 ? (
        <p className="text-sm text-slate-400">No predictions yet. Be the first!</p>
      ) : (
        <ol aria-label="Leaderboard" className="flex flex-col divide-y divide-slate-800">
          {board.entries.map((entry) => {
            const isMe = entry.userId === currentUserId
            return (
              <li
                key={entry.userId}
                aria-current={isMe ? 'true' : undefined}
                className={`flex items-center gap-3 py-2 text-sm ${isMe ? 'font-semibold text-emerald-300' : 'text-slate-200'}`}
              >
                <span className="w-8 shrink-0 text-right font-mono text-slate-400 tabular-nums">{entry.rank}.</span>
                <span className="min-w-0 flex-1 truncate">
                  {entry.name}
                  {isMe && <span className="ml-1 text-xs font-normal text-emerald-400">(you)</span>}
                </span>
                <span className="font-mono tabular-nums">{entry.points} pts</span>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
