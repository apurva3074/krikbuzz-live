import type { ReactNode } from "react";
import type { Match } from "../../api/types/match";
import {
  MATCHES_HASH,
  destinationHash,
  matchHash,
  signupHash,
} from "../../app/navigation";
import { formatOvers } from "../../lib/format";
import {
  type FormatOptions,
  formatStart,
  groupMatches,
  matchCardView,
} from "./matchCardView";
import { HOME_SECTIONS } from "./homeSections";
import { HowPredictionsWork } from "./HowPredictionsWork";
import { OverGame } from "./OverGame";
import { type LoadMatches, useMatchList } from "./useMatchList";

export interface HomePageProps {
  /** Injectable for tests; defaults to `GET /api/matches`. */
  loadMatches?: LoadMatches;
  /** How often to refresh the scores; 0 turns refreshing off. */
  refreshMs?: number;
  /** For tests: a fixed clock and time zone for start times. */
  formatOptions?: FormatOptions;
}

const wrap = "mx-auto max-w-[1440px] px-[clamp(16px,2.5vw,32px)]";
const sectionTitle =
  "font-display text-section leading-none font-bold tracking-[-0.005em] text-balance";
const condensed = "font-display font-bold";

const HERO_POINTS = [
  "AI commentary on every ball",
  "A leaderboard for each match",
  "Chat with other fans",
] as const;

/**
 * Home at `#/` (claudedesigns/Home, desktop-html): the "try one here"
 * prediction game, the live, upcoming and completed matches from the server
 * (refreshed by polling, no live socket), what is inside every match, and
 * the case for a free account.
 */
export function HomePage({
  loadMatches,
  refreshMs,
  formatOptions,
}: HomePageProps) {
  return (
    <div className="bg-kb-paper font-body text-body leading-normal text-kb-ink">
      <section
        aria-labelledby="home-title"
        className="bg-kb-yellow pt-[calc(68px+36px)] pb-10 sm:pt-[calc(80px+clamp(28px,3vw,40px))] sm:pb-[clamp(36px,4.4vw,56px)]"
      >
        <div
          className={`${wrap} grid items-center gap-x-[clamp(28px,4vw,52px)] gap-y-[30px] lg:grid-cols-2`}
        >
          <div className="flex min-w-0 flex-col items-start gap-6">
            <h2
              id="home-title"
              className={`${condensed} text-hero leading-[0.88] font-extrabold tracking-[-0.012em]`}
            >
              Call the next over before it’s bowled.
            </h2>
            <p className="max-w-[480px] text-[17px] leading-[1.55] sm:max-w-[40ch] sm:text-xl sm:leading-[1.45]">
              Follow live cricket, guess the runs in each over and climb the
              match leaderboard. Watching is free, no account needed.
            </p>
            <div className="flex w-full flex-wrap gap-2.5 sm:w-auto">
              <a
                href={MATCHES_HASH}
                className="inline-flex min-h-[50px] flex-[1_1_160px] items-center justify-center rounded-lg bg-kb-ink px-5 text-body font-bold whitespace-nowrap text-white hover:bg-kb-line sm:min-h-[52px] sm:flex-none sm:rounded-md sm:px-6"
              >
                Watch live
              </a>
              <a
                href={signupHash("/")}
                className="inline-flex min-h-[50px] flex-[1_1_200px] items-center justify-center rounded-lg border-2 border-kb-ink px-5 text-body font-bold whitespace-nowrap text-kb-ink hover:bg-kb-yellow-hover sm:min-h-[52px] sm:flex-none sm:rounded-md sm:px-6"
              >
                Create a free account
              </a>
            </div>
            <ul className="mt-1 flex w-full flex-wrap gap-x-[22px] gap-y-2.5 border-t border-kb-ink/20 pt-5 text-secondary font-semibold sm:mt-2 sm:gap-x-8 sm:gap-y-3 sm:border-kb-ink/15 sm:pt-6 sm:text-body">
              {HERO_POINTS.map((point) => (
                <li key={point} className="flex items-center gap-2 sm:gap-2.5">
                  <span
                    aria-hidden="true"
                    className="size-[9px] shrink-0 rounded-full bg-kb-green sm:size-3"
                  />
                  {point}
                </li>
              ))}
            </ul>
          </div>
          <OverGame />
        </div>
      </section>

      <Matches
        loadMatches={loadMatches}
        refreshMs={refreshMs}
        formatOptions={formatOptions}
      />

      <InsideEveryMatch />

      <HowPredictionsWork />

      <JoinSection />
    </div>
  );
}

function Matches({ loadMatches, refreshMs, formatOptions }: HomePageProps) {
  const { state, retry } = useMatchList(loadMatches, refreshMs);

  return (
    <section
      id={HOME_SECTIONS.live}
      aria-labelledby="home-live"
      className="scroll-mt-24 py-[clamp(48px,6vw,76px)]"
    >
      <div className={`${wrap} flex flex-col gap-[26px]`}>
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
          <h2 id="home-live" className={sectionTitle}>
            Live now
          </h2>
          <a
            href={MATCHES_HASH}
            className="text-body font-semibold text-kb-green underline underline-offset-4 hover:text-kb-green-dark"
          >
            Open the Match Centre
          </a>
        </div>

        {state.kind === "loading" && (
          <p className="rounded-[10px] bg-white px-6 py-[22px] text-kb-sub">
            Loading matches…
          </p>
        )}

        {state.kind === "error" && (
          <p
            role="alert"
            className="flex flex-wrap items-center gap-4 rounded-[10px] bg-white px-6 py-[22px] text-kb-sub"
          >
            Couldn&apos;t load the matches.
            <button
              type="button"
              onClick={retry}
              className="min-h-11 cursor-pointer rounded-md border-2 border-kb-green px-4 font-semibold text-kb-green hover:bg-kb-hover"
            >
              Try again
            </button>
          </p>
        )}

        {state.kind === "ready" && (
          <>
            {state.stale && (
              <p role="status" className="-mt-3 text-label text-kb-sub">
                Couldn&apos;t refresh the scores. Showing the last update.
              </p>
            )}
            <LiveNow matches={state.matches} />
          </>
        )}

        <div className="mt-[clamp(18px,2.6vw,32px)] grid grid-cols-[repeat(auto-fit,minmax(min(420px,100%),1fr))] gap-x-[clamp(32px,5vw,64px)] gap-y-9">
          <MatchRows
            id={HOME_SECTIONS.upcoming}
            title="Coming up"
            empty="No upcoming matches yet."
            matches={
              state.kind === "ready"
                ? groupMatches(state.matches).upcoming
                : null
            }
            describe={(m) => (
              <>
                <strong className="font-bold">
                  {m.startsAt === null
                    ? "Time to be confirmed"
                    : formatStart(m.startsAt, formatOptions)}
                </strong>{" "}
                <span className="text-kb-sub2">{m.format}</span>
              </>
            )}
          />
          <MatchRows
            id={HOME_SECTIONS.results}
            title="Results"
            empty="No results yet."
            matches={
              state.kind === "ready"
                ? groupMatches(state.matches).completed
                : null
            }
            describe={(m) => <ResultText match={m} />}
          />
        </div>
      </div>
    </section>
  );
}

function teamsOf(match: Match): string {
  return match.teams.map((t) => t.name).join(" v ") || match.name;
}

/** The first live match as a big green card, and up to two more beside it. */
function LiveNow({ matches }: { matches: Match[] }) {
  const live = groupMatches(matches).live;
  const [featured, ...rest] = live;

  if (!featured) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-[10px] bg-kb-green px-[clamp(22px,2.8vw,36px)] py-[clamp(22px,2.8vw,36px)] text-white">
        <p className="text-lg">No matches are live right now.</p>
        <a
          href={MATCHES_HASH}
          className="inline-flex min-h-[52px] items-center rounded-md bg-white px-6 font-bold text-kb-ink hover:bg-[#eaf1ec]"
        >
          Browse matches
        </a>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap gap-5">
      <FeaturedMatch match={featured} />
      {rest.length > 0 && (
        <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-5">
          {rest.slice(0, 2).map((m) => (
            <LiveCard key={m.id} match={m} />
          ))}
        </div>
      )}
    </div>
  );
}

function FeaturedMatch({ match }: { match: Match }) {
  const view = matchCardView(match);
  const batting = view.sides.find((s) => s.score !== null);
  const [first, second] = match.teams;
  const inningsText =
    match.innings === null ? null : `innings ${match.innings}`;
  const bowled =
    match.legalBalls === null
      ? null
      : `${formatOvers(match.legalBalls)} overs bowled`;

  return (
    <article className="flex min-w-0 flex-[1.35_1_320px] flex-wrap items-end justify-between gap-6 rounded-2xl bg-kb-green px-5 py-6 text-white sm:rounded-[10px] sm:p-[clamp(22px,2.8vw,36px)]">
      <div className="min-w-0 flex-[1_1_260px]">
        <div className="flex flex-wrap items-center gap-2.5 text-label">
          <span className="inline-flex items-center gap-1.5 rounded bg-white px-2.5 py-1 font-bold text-kb-red-text">
            <span
              aria-hidden="true"
              className="size-[7px] rounded-full bg-kb-red-text"
            />
            Live
          </span>
          <span>{[view.meta, inningsText].filter(Boolean).join(", ")}</span>
        </div>
        <h3
          className={`${condensed} mt-4 text-live-teams leading-[1.02] break-words`}
        >
          {first && second ? (
            <>
              {first.name} <br />v {second.name}
            </>
          ) : (
            teamsOf(match)
          )}
        </h3>
        <p className="mt-3.5 text-body text-[#e3f3ea]">
          {batting && bowled ? `${batting.name} batting, ${bowled}` : view.note}
        </p>
      </div>
      <div className="flex w-full flex-[1_1_220px] flex-col items-stretch gap-3.5 sm:max-w-[320px]">
        {batting?.score && (
          <div className="text-right font-display text-live-score leading-[0.9] font-extrabold tracking-[-0.02em]">
            {batting.score}
          </div>
        )}
        <a
          href={matchHash(match.id)}
          className="inline-flex min-h-[50px] items-center justify-center rounded-lg bg-white px-6 text-body font-bold text-kb-ink hover:bg-[#eaf1ec]"
        >
          Watch this match
        </a>
      </div>
    </article>
  );
}

function LiveCard({ match }: { match: Match }) {
  const view = matchCardView(match);
  return (
    <article className="flex flex-1 flex-col gap-2.5 rounded-[10px] bg-white px-[clamp(18px,2.2vw,28px)] py-[22px]">
      <div className="flex items-center gap-3 text-base">
        <span className="font-bold text-kb-red-text">Live</span>
        <span className="text-kb-sub2">{view.meta}</span>
      </div>
      <div>
        {view.sides.map((side) => (
          <div key={side.id} className="flex items-baseline gap-2.5">
            <span className={`${condensed} flex-1 text-figure leading-[1.15]`}>
              {side.name}
            </span>
            <span className="text-label text-kb-sub2">{side.detail}</span>
            <span
              className={`${condensed} min-w-[78px] text-right text-score-sm leading-[1.1]`}
            >
              {side.score}
            </span>
          </div>
        ))}
      </div>
      <div className="mt-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <span className="text-base">{view.note}</span>
        <a
          href={matchHash(match.id)}
          aria-label={`Watch ${teamsOf(match)}`}
          className="inline-flex min-h-11 items-center text-base font-bold text-kb-green underline-offset-4 hover:text-kb-green-dark hover:underline"
        >
          Watch
        </a>
      </div>
    </article>
  );
}

/** "Hawks won by 5 wickets", with the winner in bold when the summary starts with it. */
function ResultText({ match }: { match: Match }) {
  const result = match.latestResult;
  if (!result) return <span className="text-kb-sub2">Match finished</span>;
  const winner = match.teams.find((t) => t.id === result.winnerTeamId)?.name;
  if (winner && result.summary.startsWith(winner)) {
    return (
      <>
        <strong className="font-bold">{winner}</strong>{" "}
        <span className="text-kb-sub2">
          {result.summary.slice(winner.length).trim()}
        </span>
      </>
    );
  }
  return <span className="text-kb-sub2">{result.summary}</span>;
}

interface MatchRowsProps {
  id: string;
  title: string;
  empty: string;
  /** null while the list is loading or failed. */
  matches: Match[] | null;
  describe: (match: Match) => ReactNode;
}

function MatchRows({ id, title, empty, matches, describe }: MatchRowsProps) {
  const shown = matches?.slice(0, 4) ?? [];
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-24">
      <h2
        id={`${id}-title`}
        className={`${condensed} border-b-2 border-kb-ink pb-3.5 text-context leading-none`}
      >
        {title}
      </h2>
      {matches !== null && shown.length === 0 && (
        <p className="py-4 text-kb-sub">{empty}</p>
      )}
      {shown.length > 0 && (
        <ul className="m-0 list-none p-0">
          {shown.map((m) => (
            <li key={m.id} className="border-b border-kb-rule last:border-b-0">
              <a
                href={matchHash(m.id)}
                className="flex flex-wrap items-baseline justify-between gap-x-[18px] gap-y-0.5 py-4 text-kb-ink no-underline hover:bg-kb-hover"
              >
                <span className={`${condensed} text-player leading-[1.2]`}>
                  {m.teams.length === 2 ? (
                    <>
                      {m.teams[0]!.name}{" "}
                      <span className="font-semibold text-kb-sub2">v</span>{" "}
                      {m.teams[1]!.name}
                    </>
                  ) : (
                    m.name
                  )}
                </span>
                <span className="text-base leading-[1.4]">{describe(m)}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const INSIDE = [
  {
    title: "Commentary",
    text: "A line on every ball, as it’s bowled.",
    href: MATCHES_HASH,
  },
  {
    title: "Leaderboard",
    text: "10 points for the right range, 3 for the one next to it.",
    href: destinationHash("/leaderboard"),
  },
  {
    title: "Match chat",
    text: "Talk through each over with other fans.",
    href: destinationHash("/chat"),
  },
] as const;

function InsideEveryMatch() {
  return (
    <section
      aria-labelledby="home-inside"
      className="bg-kb-night py-[clamp(48px,6.4vw,84px)] text-white"
    >
      <div
        className={`${wrap} flex flex-wrap items-center gap-x-[clamp(36px,6vw,80px)] gap-y-11`}
      >
        <figure className="flex min-w-0 flex-[1.3_1_320px] flex-col items-start gap-[22px]">
          <blockquote
            className={`${condensed} text-quote leading-[0.92] font-extrabold text-balance`}
          >
            “How did over 6 go for 13?”
          </blockquote>
          <p className="max-w-[420px] rounded-[14px_14px_14px_4px] bg-white px-[18px] py-4 text-[17px] leading-[1.45] text-kb-ink sm:max-w-[40ch] sm:px-[22px] sm:py-[18px] sm:text-xl">
            A four and a single off the bat, then four byes and four leg byes.
          </p>
          <figcaption className="max-w-[420px] text-secondary leading-[1.55] text-kb-mute2 sm:max-w-[46ch] sm:text-body">
            Ask the Match answers questions using only the scorecard. If the
            answer isn’t there, it says so.
          </figcaption>
        </figure>
        <div className="min-w-0 flex-[1_1_300px]">
          <h2 id="home-inside" className={`${sectionTitle} pb-5`}>
            Inside every match
          </h2>
          <ul className="m-0 list-none p-0">
            {INSIDE.map((item) => (
              <li
                key={item.title}
                className="border-t border-[#3a5548] py-[18px]"
              >
                <a
                  href={item.href}
                  className={`${condensed} text-figure leading-[1.15] text-white underline decoration-2 underline-offset-[5px] hover:text-kb-yellow`}
                >
                  {item.title}
                </a>
                <p className="mt-[5px] text-body leading-[1.45] text-kb-mute2">
                  {item.text}
                </p>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

const FEATURES: readonly { label: string; anonymous: boolean }[] = [
  { label: "Live scores", anonymous: true },
  { label: "Ball-by-ball updates", anonymous: true },
  { label: "Predict the next over", anonymous: false },
  { label: "Chat with other fans", anonymous: false },
];

function Included() {
  return (
    <svg
      role="img"
      aria-label="Included"
      width="22"
      height="22"
      viewBox="0 0 22 22"
      fill="none"
      stroke="#146C43"
      strokeWidth="3"
      className="mx-auto"
    >
      <path d="M4 11.5l5 5L18 6" />
    </svg>
  );
}

function JoinSection() {
  return (
    <section
      aria-labelledby="home-join"
      className="py-[clamp(52px,6.5vw,84px)]"
    >
      <div
        className={`${wrap} flex flex-wrap items-center gap-x-[72px] gap-y-9`}
      >
        <div className="flex flex-[1_1_300px] flex-col items-start gap-[18px]">
          <h2 id="home-join" className={sectionTitle}>
            Watch without an account. Join in with one.
          </h2>
          <p className="max-w-[42ch] text-lg text-kb-sub">
            Every score is open to everyone. Sign up, also free, when you want
            to predict and chat.
          </p>
          <a
            href={signupHash("/")}
            className="inline-flex min-h-[52px] items-center justify-center rounded-md bg-kb-green px-6 text-body font-bold text-white hover:bg-kb-green-dark"
          >
            Create a free account
          </a>
        </div>
        <table className="w-full max-w-[620px] flex-[1_1_340px] border-separate border-spacing-0">
          <thead>
            <tr>
              <th
                scope="col"
                className="w-1/2 border-b-2 border-kb-ink pb-3.5 text-left text-base"
              >
                <span className="sr-only">Feature</span>
              </th>
              <th
                scope="col"
                className="w-1/4 border-b-2 border-kb-ink px-1 pb-3.5 align-bottom text-base leading-tight"
              >
                No account
              </th>
              <th
                scope="col"
                className="w-1/4 border-b-2 border-kb-ink px-1 pb-3.5 align-bottom text-base leading-tight"
              >
                Free account
              </th>
            </tr>
          </thead>
          <tbody>
            {FEATURES.map((f, i) => {
              const cell = `py-4 text-body ${i < FEATURES.length - 1 ? "border-b border-kb-rule" : ""}`;
              return (
                <tr key={f.label}>
                  <th scope="row" className={`${cell} text-left font-medium`}>
                    {f.label}
                  </th>
                  <td className={`${cell} text-center`}>
                    {f.anonymous ? (
                      <Included />
                    ) : (
                      <span className="text-label text-kb-sub2">No</span>
                    )}
                  </td>
                  <td className={`${cell} text-center`}>
                    <Included />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
