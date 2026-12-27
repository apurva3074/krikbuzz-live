# Match REST API

Server: `server/`. Routes: `src/modules/matches/matches.routes.ts`; the list
query: `src/modules/matches/matches.catalog.ts`. Errors use the shared shape
`{ "error": { "code", "message", "details?" } }`.

| Method and path | Access |
|---|---|
| `GET /api/matches` | public |
| `GET /api/matches/:id/balls?since=<seq>` | public |
| `POST /api/matches/:id/simulate` | `ADMIN` only |
| `POST /api/matches/:id/predictions` | authenticated |
| `GET /api/matches/:id/predictions/me` | authenticated |
| `GET /api/matches/:id/leaderboard` | public |
| `GET /api/matches/:id/chat` | public |
| `POST /api/matches/:id/chat` | authenticated |

## `GET /api/matches`

Every match, oldest first (then by id), read in **one** SQL statement
(`Match LEFT JOIN MatchState`, its two `Team`s and its latest
`MatchResult`): no per-match query.

```json
{
  "matches": [
    {
      "id": "demo",
      "name": "Krikbuzz Live Demo Match",
      "status": "LIVE",
      "venue": "Krikbuzz Oval",
      "format": "T20",
      "startsAt": null,
      "teams": [
        { "id": "team1", "name": "Coastal Comets", "shortName": "COM", "batting": true },
        { "id": "team2", "name": "Highland Hawks", "shortName": "HAW", "batting": false }
      ],
      "battingTeamId": "team1",
      "innings": 1,
      "runs": 42,
      "wickets": 2,
      "legalBalls": 36,
      "runRate": 7,
      "lastSeq": 39,
      "latestResult": {
        "loopNo": 2,
        "resultType": "WON_BY_WICKETS",
        "winnerTeamId": "team2",
        "margin": 4,
        "summary": "Highland Hawks won by 4 wickets",
        "team1": { "runs": 118, "wickets": 7, "legalBalls": 60 },
        "team2": { "runs": 121, "wickets": 6, "legalBalls": 57 }
      }
    }
  ]
}
```

| Field | Source |
|---|---|
| `id`, `name`, `status` | `Match` (`status`: `UPCOMING`, `LIVE` or `COMPLETED`) |
| `venue`, `format`, `startsAt` | `Match`. `venue` is `null` when not known; `format` is `T20`, `ODI` or `TEST`; `startsAt` is the scheduled start (ISO 8601) or `null` when not scheduled (the always-live demo match) |
| `teams` | the match's persisted sides (`Match.team1Id`/`team2Id` joined to `Team`), team 1 first. Each is `{ id, name, shortName, batting }`. A side the match has no team for is left out, never invented: a match without teams has `[]` |
| `teams[].batting`, `battingTeamId` | the side batting in the **current innings**, from `MatchState.innings`: team 1 bats in odd innings (1, 3, …), team 2 in even ones (the rule the simulator's roster and the schema use). `battingTeamId` is that side's id, or `null` without a `MatchState` or when that side has no team |
| `innings`, `runs`, `wickets`, `legalBalls`, `lastSeq` | `MatchState`: the persisted live innings state (`lastSeq` = seq of the latest persisted ball, `0` before the first) |
| `runRate` | derived: `runs × 6 / legalBalls`, rounded to 2 decimals; `0` before the first legal ball |
| `latestResult` | the `MatchResult` with the highest `loopNo`, or `null` before any has completed. Each loop of the demo match is a whole match, so while a loop is live this is the **previous** loop's result. `resultType` is `WON_BY_RUNS`, `WON_BY_WICKETS` or `TIE`; `winnerTeamId` and `margin` (runs, or wickets in hand) are `null` exactly for a `TIE`; `team1` and `team2` are each side's final innings total (`runs`, `wickets`, `legalBalls`) in that loop |

A match without a `MatchState` row has `null` for `innings`, `runs`,
`wickets`, `legalBalls`, `runRate`, `lastSeq` and `battingTeamId` (never
invented values). The simulator always creates both rows together, so this
happens only for matches created some other way. No matches:
`{ "matches": [] }`.

## `GET /api/matches/:id/balls?since=<seq>`

Every stored ball of the match with `seq > since`, ascending, as the same
`ball` events the WebSocket sends (`type: "ball"`, integer `seq`, and the
delivery fields; see `realtime.messages.ts`).

Each ball also names its players, next to the unchanged ids:
`strikerName`, `nonStrikerName`, `bowlerName`, and `playerOutName` (the
dismissed player, on a wicket; `null` otherwise). The four fields are always
present; a name is `null` when its id has no `Player` row or names are
briefly unavailable (the ball itself is never delayed or dropped for a
name). Names are loaded with one batched, cached query per page, never one
query per ball.

Each ball in this history also carries `commentary`: its AI commentary line
(see [ai.md](ai.md)), or `null` when it has none yet. Lines are written a few
seconds after their ball, so a recent ball may still be `null`. They are read
with one query per page and, like names, are display-only: a failed read
leaves them `null` instead of failing the history. (The WebSocket's `ball`
events do not carry it; lines arrive there as separate `commentary` events.)

```json
{ "balls": [ { "type": "ball", "matchId": "demo", "seq": 1, "...": "...", "commentary": "Driven through the covers for four!" } ] }
```

| Input | Result |
|---|---|
| `since` absent | `since = 0`: the whole history |
| `since` = integer `0`–`2147483647` (no sign, decimals, exponent or leading zeros), given once | balls after it; `[]` when there are none (also when `since` is at or past the last ball) |
| anything else, or `since` given twice | `400 VALIDATION_ERROR` |
| match id over 64 characters | `400 VALIDATION_ERROR` |
| unknown match | `404 NOT_FOUND` ("Match not found") |
| match without balls | `200 { "balls": [] }` |

**No result limit, no truncation.** The history is read from PostgreSQL with
`loadDeliveriesAfter()` in pages of 1000 and streamed to the client page by
page with backpressure, so a request holds at most one page in memory,
however long the history. Each page must continue the previous one
(`seq` + 1); the history is never shortened:

- A failure before the response starts (the first page) is an ordinary
  error response (`500`, or `503` on pool exhaustion).
- A failure after it started (a later page, or a gap in the stored history)
  **aborts the connection**: the client receives incomplete JSON, never a
  valid but shortened list.

At most `HTTP_MAX_CONCURRENT_BALL_HISTORY_READS` (default **4**) history
reads run at once per instance; more get `503 SERVICE_UNAVAILABLE` with
`Retry-After: 5`. Every read uses the main database pool, and an exhausted
pool answers `503` with `Retry-After`.

## `POST /api/matches/:id/simulate`

Bowls the next ball of the simulated match **now**, through the simulator's
normal path (generation, scoring, compare-and-update persistence, the ball
notification), and returns it. No request body.

| Case | Response |
|---|---|
| no or invalid token | `401 UNAUTHENTICATED` |
| `FAN` (any match id, even unknown) | `403 FORBIDDEN` |
| `ADMIN`, unknown match | `404 NOT_FOUND` |
| `ADMIN`, an existing match the simulator does not drive | `409 MATCH_NOT_SIMULATED` |
| `ADMIN`, this instance is not the simulator leader (or is still recovering, or halted) | `503 SIMULATOR_UNAVAILABLE`, `Retry-After: 5` |
| `ADMIN`, 8 manual deliveries already waiting, or the loop could not start it within 10 s | `503 SIMULATOR_UNAVAILABLE`, `Retry-After: 5` (nothing was written) |
| `ADMIN`, persisting failed | `503 SIMULATOR_UNAVAILABLE` (nothing was written; the simulator recovers as after any failed tick) |
| `ADMIN`, success | `200 { "ball": { "type": "ball", "seq": …, … } }` |

Authorization is checked first (the role is read from the database on every
request), so a `FAN` cannot probe which matches exist.

### Serialization and leadership

The simulator runs one loop per process, and only on the instance that holds
the PostgreSQL advisory-lock leadership. A manual delivery is **queued for
that loop** and runs as its next tick, ahead of the next scheduled one. The
HTTP handler never calls the scoring or persistence code itself, so a manual
delivery and a scheduled delivery can never run concurrently: `tick()` has
exactly one caller. Both use the same compare-and-update on
`MatchState.lastSeq`, so `seq` stays gap-free.

Manual and scheduled deliveries share this one serialized loop, and a
waiting manual delivery runs before a due scheduled tick. A single manual
ball does not cancel or reschedule the next scheduled one (the 2.5 s cadence
keeps its timing), but a scheduled tick that falls due while a manual
delivery is running waits for it. A sustained stream of manual requests
(the queue holds up to 8) can therefore delay scheduled ticks for as long as
it lasts; nothing is lost or reordered, and scheduled delivery resumes once
the queue is empty.

The request is **not routed** to another instance. An instance that is not
the leader answers `503` with `Retry-After`. With a single instance (the
current deployment) the instance is the leader once it has recovered. With
several instances behind a load balancer, a request that lands on a
non-leader gets `503` and should be retried; routing it to the leader would
need a cross-instance command channel, which does not exist (see the
implementation report).

## Teams and players

`Team` and `Player` (migration `20261226090000_add_teams_and_players`) hold
display data only. A player's `id` is exactly the id the simulator writes into
`Ball` and `MatchState` (`team1-p01` … `team2-p11`), and those columns have no
foreign key to `Player`, so ball history never depends on these rows.

The demo match's teams are `team1` (Coastal Comets, COM) and `team2`
(Highland Hawks, HAW), 11 players each; all names are fictional. The canonical
list is `src/modules/teams/teams.demo.ts`, and a unit test keeps it identical
to the rows the migration inserts.

- **Seeding.** The migration inserts the teams and players. To create any
  that are missing (for example after one was removed), run
  `npm run db:seed:teams` (compiled; `npm run db:seed:teams:dev` with
  tsx). It is idempotent: it creates missing rows by their fixed ids, never
  modifies an existing row, never touches matches, scores or ball history,
  and refuses, writing nothing, when an existing player conflicts (a demo id
  on another team or slot, or another player in a demo slot). It uses
  `DATABASE_URL` from the server's validated configuration, so in production
  the server's other required variables (including `WS_ALLOWED_ORIGINS`)
  must be set too.
- **The demo match.** The simulator creates a new demo match with `team1Id
  = team1` and `team2Id = team2`. An existing demo match without teams (created
  before teams existed) gets them when the simulator recovers it, before
  marking it LIVE. This is a conditional update that never overwrites an
  existing assignment, never touches `MatchState` or `Ball`, and is a no-op
  when repeated. The migration links an existing demo match the same way. If
  the `Team` rows are missing, creating a **new** demo match halts the
  simulator with `TEAMS_NOT_FOUND` (run `npm run db:seed:teams`). Linking an
  **existing** match only logs a warning and simulation continues.

## Predictions and leaderboard

Module: `src/modules/predictions/`. Migration:
`20261227090000_add_prediction_settlement`.

A signed-in user predicts the runs (extras included) of one over:
`0-5`, `6-10` or `11+`. Points: correct bucket 10, neighbouring bucket 3, two
buckets away 0 (`predictions.scoring.ts`).

### `POST /api/matches/:id/predictions`

Body `{ "innings": 1, "over": 0, "bucket": "6-10" }` (`over` is zero-based,
like ball events). The loop is always the server's `MatchState.loopNo`; a
client `loopNo` (or any other field) is ignored.

| Condition | Response |
|---|---|
| saved | `201 { prediction }` |
| invalid body (innings not 1/2, over not an integer ≥ 0, unknown bucket), over beyond the innings' last over, match id over 64 characters | `400 VALIDATION_ERROR` |
| no / invalid / expired token | `401 UNAUTHENTICATED` |
| unknown match | `404 NOT_FOUND` |
| the user already predicted this over (this loop) | `409 PREDICTION_EXISTS` |
| the over has started (any delivery of it is persisted), or its innings is over | `409 OVER_STARTED` |
| not open yet (a later innings, the match is not LIVE) | `409 PREDICTION_NOT_OPEN` |

Open: any over of the current innings that has not started; during innings 1
also over 0 of innings 2.

`prediction` is `{ id, matchId, loopNo, innings, over, bucket, status,
points, actualRuns, createdAt, settledAt }`; `status` is `PENDING`,
`SETTLED` or `VOID`.

**Concurrency.** The submission's transaction (READ COMMITTED) first locks the
match's `MatchState` row with `SELECT … FOR UPDATE` — the row every ball's
transaction locks with its compare-and-update — and only then reads the loop,
innings and last started over and inserts. So a submission and the first ball
of its over are strictly ordered: either the prediction commits first (and the
ball later settles it) or the ball commits first and the submission sees the
started over (`409`). Duplicates are serialized by the same lock and stopped by
the unique key `(userId, matchId, loopNo, innings, over)`
(`INSERT … ON CONFLICT DO NOTHING`).

### Settlement

In the ball's own transaction (`persistDelivery`), after the Ball insert:

- a ball that ends its over (sixth legal ball) or its innings settles that
  over's `PENDING` predictions with the over's runs (every delivery of that
  loop, innings and over: an incomplete over when the innings ended mid-over);
- a ball that ends its innings voids the `PENDING` predictions for that
  innings' later overs (`VOID`, 0 points);
- the same over in a later loop is a different prediction.

A failure rolls back the ball, the state and the settlement together.

### `GET /api/matches/:id/predictions/me`

`200 { matchId, currentLoopNo, predictions }`: the caller's predictions for
the match, newest over first (at most 50). `401` without a token, `404` for an
unknown match.

### `GET /api/matches/:id/leaderboard`

Public. `200 { leaderboard: { matchId, asOfSeq, entries } }`, each entry
`{ rank, userId, name, points }`: total points over every prediction of the
match (all loops), users with at least one prediction, each once. Highest
points first; ties share a rank (`1, 1, 3`) and are listed by name, then id.
At most 50 entries. Never an email, password hash or token. `asOfSeq` is
`MatchState.lastSeq` read in the same statement: keep the leaderboard with the
highest value. `404` for an unknown match.

### WebSocket `leaderboard` message

After a ball that settled or voided predictions commits, its transaction's
`NOTIFY krikbuzz_leaderboard` (sent after the ball's own notification) makes
each instance read the leaderboard once per match (coalesced, never awaited by
the listener, so ball delivery is never delayed) and send
`{ "type": "leaderboard", matchId, seq, asOfSeq, entries }` to its LIVE
subscribers only. It does not move the cursor and is not replayed; clients read
the REST leaderboard when they (re)connect. A failed read is logged and
dropped; it cannot affect the committed ball.

## Match chat

Module: `src/modules/chat/`. Migration: `20261228090000_add_chat_message_seq`.
Reading is public; sending needs a Bearer token. The sender is always the
token's user: a `userId`, name or `seq` in the body is ignored.

`ChatMessageView` is `{ id, matchId, seq, text, createdAt, user: { id, name } }`
— never an email, role or moderation flag. `seq` numbers a match's messages
1, 2, 3, … with no gaps, in commit order, independently of ball `seq`s.

### `POST /api/matches/:id/chat`

Body `{ "text": "Great shot!" }`. The text is trimmed, `\r\n` becomes `\n`,
and it must then have 1–500 characters (Unicode code points), at most 5 line
breaks and no other control characters.

| Condition | Response |
|---|---|
| sent | `201 { message }` |
| invalid text, invalid match id | `400 VALIDATION_ERROR` |
| no / invalid / expired token | `401 UNAUTHENTICATED` |
| unknown match | `404 NOT_FOUND` |
| the match is not `LIVE` | `409 MATCH_NOT_LIVE` |
| the same user sent the same text in this match within 30 s | `409 DUPLICATE_MESSAGE` |
| rejected by AI moderation | `422 MESSAGE_REJECTED`; `error.message` is the reason, written for the sender; `error.details.category` (e.g. `harassment`) |
| moderation could not run in time | `503 MODERATION_UNAVAILABLE` with `Retry-After: 5` (nothing is saved) |
| more than 5 messages in 10 s or 30 in a minute (per user) | `429 TOO_MANY_REQUESTS` with `Retry-After` |

**AI moderation.** Every message is checked by AI *before* it is saved
(order: rate limit, moderation, then the send). A rejected message is never
stored or broadcast and still counts against the rate limit; if moderation is
unavailable the send fails closed with `503` (and does not count). With
`AI_PROVIDER=off` messages are not moderated. See [ai.md](ai.md).

**Ordering and delivery.** One READ COMMITTED transaction takes
`pg_advisory_xact_lock` on the match's chat key (only chat writes of that
match wait for it — never balls or predictions), checks the match and the
duplicate rule, assigns `seq = max + 1`, inserts, and sends
`NOTIFY krikbuzz_chat` with the message. The notification is delivered only
when the transaction commits, so a message is stored before it is broadcast
and a rolled-back one is never broadcast. The unique key `(matchId, seq)` is
the final guard. Rate limits are in memory, per server instance; a send that
fails with a server error does not count.

### `GET /api/matches/:id/chat`

| Query | Result |
|---|---|
| none | the latest `limit` messages |
| `before=<seq>` | the `limit` messages before it (older) |
| `after=<seq>` | the `limit` messages after it (newer: recovery after a gap or reconnect) |
| `limit` | 1–100, default 50 |

`200 { messages, hasMore }`, always ascending `seq`; `hasMore` says whether
more exist beyond the page (older for latest/`before`, newer for `after`).
`400` for `before` and `after` together or a malformed number, `404` for an
unknown match.

**Moderation.** A message is hidden from history and never broadcast when
`isModerated` is true and `isApproved` false. New messages are stored
unmoderated, so they are visible. A hidden message leaves a hole in the
visible `seq`s; clients treat a seq that recovery never returns as hidden.

### WebSocket `chat` message

Each instance's listener receives the `krikbuzz_chat` notification (it
carries the whole message, so nothing is read back) and the feed sends
`{ "type": "chat", matchId, message }` to the match's LIVE subscribers on the
existing socket. It does not move the ball cursor and is not replayed. A
subscriber that is catching up, or whose send queue is full, does not get it:
clients keep the highest contiguous `seq` and, on a gap or after every
(re)connection, fetch `GET …/chat?after=<seq>` (repeating while `hasMore`).

## Ask the Match

### `POST /api/matches/:id/ask`

Authenticated. Body `{ "question": "How many runs do they need?" }`
(whitespace collapsed, then 3–300 characters, no control characters).

The server's stats service computes the match's facts from persisted data
(score, overs, run rates, every batter's and bowler's figures, extras, fall of
wickets, partnership, target and required rate, the latest result). The AI
only phrases an answer from those facts; then every number in the answer
(digits and number words) is checked against the fact values and the
question. An answer that fails the check is never returned. See
[ai.md](ai.md).

| Condition | Response |
|---|---|
| answered | `200 { "answered": true, "answer", "facts": [{ key, label, value }], "asOfSeq" }` (`facts`: the facts the answer used) |
| the data can't answer it | `200 { "answered": false, "reason": "UNANSWERABLE", "answer": <fixed refusal text>, "asOfSeq" }` |
| the answer had a number not in the facts | `200 { "answered": false, "reason": "UNVERIFIED", ... }` |
| the match has no live data yet | `200 { "answered": false, "reason": "NO_DATA", "asOfSeq": null, ... }` |
| invalid question or match id | `400 VALIDATION_ERROR` |
| no / invalid / expired token | `401 UNAUTHENTICATED` |
| unknown match | `404 NOT_FOUND` |
| more than 5 questions a minute or 30 an hour (per user) | `429 TOO_MANY_REQUESTS` with `Retry-After` |
| no AI configured, or it did not answer | `503 AI_UNAVAILABLE` with `Retry-After: 5` |

`asOfSeq` is the `MatchState.lastSeq` the facts were computed at.

### WebSocket `commentary` message

`{ "type": "commentary", matchId, ballSeq, text }`: the AI commentary line of
ball `ballSeq`, sent when it is stored (after the ball's own `ball` event).
Like `chat`, it goes only to LIVE subscribers, does not move the ball cursor
and is not replayed: clients recover missed lines from
`GET /api/matches/:id/balls` (each ball's `commentary`).
