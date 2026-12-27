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
    <section
      id="leaderboard"
      aria-labelledby="leaderboard-title"
      className="m-[5px] flex min-w-0 flex-[1_1_260px] flex-col gap-3 rounded-[10px] bg-kb-night px-[clamp(18px,2.4vw,28px)] py-[22px] text-white shadow-[0_0_0_5px_#fff] max-sm:m-0 max-sm:rounded-[14px] max-sm:border-[3px] max-sm:border-white max-sm:shadow-none max-sm:px-[18px] max-sm:py-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 id="leaderboard-title" className="font-display text-card-title leading-[1.05] font-bold">
          Leaderboard
        </h3>
        <span className="text-label text-kb-mute">10 correct · 3 neighbouring · 0 otherwise</span>
      </div>
      {board === null ? (
        error === null ? (
          <p className="text-label text-kb-mute">Loading the leaderboard…</p>
        ) : (
          <p role="alert" className="text-label text-[#ff8a9b]">
            The leaderboard could not be loaded.
          </p>
        )
      ) : board.entries.length === 0 ? (
        <p className="text-label text-kb-mute">No predictions yet. Be the first!</p>
      ) : (
        <ol aria-label="Leaderboard" className="flex flex-col divide-y divide-kb-line">
          {board.entries.map((entry) => {
            const isMe = entry.userId === currentUserId
            return (
              <li
                key={entry.userId}
                aria-current={isMe ? 'true' : undefined}
                className={`flex items-baseline gap-3.5 py-3 text-body font-semibold ${isMe ? 'text-kb-yellow' : 'text-white'}`}
              >
                <span className="w-6 shrink-0 font-display text-chip font-bold tabular-nums">{entry.rank}</span>
                <span className="min-w-0 flex-1 truncate">
                  {entry.name}
                  {isMe && <span className="ml-1 text-sm font-normal">(you)</span>}
                </span>
                <span className="font-display text-2xl font-bold tabular-nums">{entry.points} pts</span>
              </li>
            )
          })}
        </ol>
      )}
      {currentUserId === null && board !== null && (
        <p className="mt-auto border-t border-kb-line pt-3.5 text-label text-kb-mute">Log in to see where you rank.</p>
      )}
    </section>
  )
}
