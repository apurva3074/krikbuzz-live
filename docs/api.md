# Match REST API

Server: `server/`. Routes: `src/modules/matches/matches.routes.ts`; the list
query: `src/modules/matches/matches.catalog.ts`. Errors use the shared shape
`{ "error": { "code", "message", "details?" } }`.

| Method and path | Access |
|---|---|
| `GET /api/matches` | public |
| `GET /api/matches/:id/balls?since=<seq>` | public |
| `POST /api/matches/:id/simulate` | `ADMIN` only |

## `GET /api/matches`

Every match, oldest first (then by id), read in **one** SQL statement
(`Match LEFT JOIN MatchState`): no per-match query.

```json
{
  "matches": [
    {
      "id": "demo",
      "name": "Krikbuzz Live Demo Match",
      "status": "LIVE",
      "teams": [],
      "innings": 1,
      "runs": 42,
      "wickets": 2,
      "legalBalls": 36,
      "runRate": 7,
      "lastSeq": 39
    }
  ]
}
```

| Field | Source |
|---|---|
| `id`, `name`, `status` | `Match` (`status`: `UPCOMING`, `LIVE` or `COMPLETED`) |
| `teams` | **always `[]`**: this schema persists no teams (no `Team` table, no team columns on `Match`). It is never filled with invented names. |
| `innings`, `runs`, `wickets`, `legalBalls`, `lastSeq` | `MatchState`: the persisted live innings state (`lastSeq` = seq of the latest persisted ball, `0` before the first) |
| `runRate` | derived: `runs × 6 / legalBalls`, rounded to 2 decimals; `0` before the first legal ball |

A match without a `MatchState` row has `null` for `innings`, `runs`,
`wickets`, `legalBalls`, `runRate` and `lastSeq` (never invented values).
The simulator always creates both rows together, so this happens only for
matches created some other way. No matches: `{ "matches": [] }`.

## `GET /api/matches/:id/balls?since=<seq>`

Every stored ball of the match with `seq > since`, ascending, as the same
`ball` events the WebSocket sends (`type: "ball"`, integer `seq`, and the
delivery fields; see `realtime.messages.ts`).

```json
{ "balls": [ { "type": "ball", "matchId": "demo", "seq": 1, "...": "..." } ] }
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
