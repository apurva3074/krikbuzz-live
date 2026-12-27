# Live Match WebSocket (public)

Server: `server/`. The gateway is `src/modules/realtime/realtime.gateway.ts`;
the message contract is `src/modules/realtime/realtime.messages.ts`.

## Endpoint

```
ws(s)://<host>/ws?matchId=<id>[&since=<seq>]
```

| Parameter | Required | Rules |
|---|---|---|
| `matchId` | yes, once | 1–64 characters (the demo match is `demo`) |
| `since` | no, at most once | integer `0`–`2147483647`, no sign, decimals or leading zeros |

Any other query parameter is ignored. **The endpoint is public**: no token,
login or message is needed; the query alone starts the snapshot (no `since`)
or the replay (`since=S`). **Never put a token in the URL**: a `token`
parameter is ignored, and URLs end up in logs.

Refused **before** the WebSocket upgrade, as plain HTTP:

| Status | When |
|---|---|
| `404` | any path other than `/ws` |
| `400` | missing or invalid `matchId` / `since` |
| `403` | an `Origin` header that is not allowed (see [Origins](#origins)); a request **without** `Origin` is never refused for it |
| `429` | too many upgrade attempts from this client address (with `Retry-After`, in seconds), or too many connections from it (see [Heartbeats and limits](#heartbeats-and-limits)) |
| `503` | live updates unavailable (no ball-notification listener, or it is reconnecting), the server is shutting down, a server-wide connection limit is reached, or the server's database reads are saturated (then with `Retry-After: 5`; see [Database pools](#database-pools)) |

Browsers do not expose the status of a refused upgrade to JavaScript: the
`WebSocket` only reports an error and a `1006` close. Reconnect with backoff
(starting at a few seconds) rather than immediately.

## Access: anonymous, with an optional token

Connections are **anonymous**. A client that connects receives `ready` (or
its replay) without sending anything. A token is never required, and no role
is ever refused.

A client *may* send, once, at any time:

```json
{ "type": "auth", "token": "<JWT from /api/auth/login or /api/auth/signup>" }
```

- A valid token of **any role** (`FAN` or `ADMIN`) is accepted; delivery is
  the same either way. The token is verified exactly as for the HTTP API
  (signature, issuer, audience, expiry, user still present).
- An invalid or expired token closes the connection with `4401` (the client
  asserted an identity that does not hold; reconnect without it or with a
  fresh one). A verification taking longer than 5 s closes with `4408`.
- A connection with a verified token counts against the per-user limit
  (5 by default, `4429` beyond it) and is closed with `4401` when its token
  expires. Anonymous connections are never limited per user.
- Text frame, valid JSON, no other fields; this is the **only** message a
  client may send, and only once. Anything else, including a second auth
  message or a "subscribe" message, closes with `4400`.

## Messages from the server

All are JSON text frames: `ready`, `resumed` and `ball` (exact fields in
`realtime.messages.ts`), plus, once the connection is live, `leaderboard` (the
prediction leaderboard after a settlement — see docs/api.md "Predictions and
leaderboard"), `chat` (one committed chat message with its own gap-free
per-match `message.seq` — see docs/api.md "Match chat") and `commentary`
(one AI commentary line for ball `ballSeq`, sent after that ball — see
docs/ai.md). None of these is a
delivery: they do not move the ball cursor and are not replayed; clients
recover them over REST after reconnecting. Clients still send nothing but
the optional `auth` message: chat messages are sent with
`POST /api/matches/:id/chat`. Every ball has a unique, gap-free `seq` per match
that never resets across innings or loops. The client's **cursor** is the
`seq` of the last ball it applied.

Every `ball`, replayed or live (and in `GET /api/matches/:id/balls`), has the
same fields. Next to the unchanged player ids it carries display names:
`strikerName`, `nonStrikerName`, `bowlerName`, and `playerOutName` (the
dismissed player on a wicket, otherwise `null`). A name is `null` when its id
has no `Player` row or names are briefly unavailable; delivery never waits
for a name. The server loads names with one batched, cached query per page
of balls (see [api.md](api.md#teams-and-players)).

### Fresh connection (no `since`)

1. `ready`: a snapshot of the persisted match state after ball `lastSeq`.
2. Then `ball` events with `seq` `lastSeq+1`, `lastSeq+2`, … in order.

### Reconnect (`since=S`)

`since` is the `seq` of the last ball the client applied (`since=0`: from the
first ball). No `ready` is sent, however far behind `S` is: **every** missed
ball is replayed. There is no replay limit and no snapshot fallback.

1. `ball` events with `seq` in `(S, H]`, where `H` is the latest persisted ball
   when the reconnect started.
2. `resumed`: `{ "type": "resumed", "matchId", "requestedSince": S, "replayedThroughSeq": H }`.
3. Then live `ball` events from `H+1` on, with no gaps and no repeats.

A `since` greater than the match's latest ball is closed with `4409`.

The replay is read from PostgreSQL in pages of up to 500 balls (each page
under the instance's read admission, see below) and sent at the client's own
pace through a bounded per-connection queue. Balls committed during the
replay are buffered (bounded; on overflow the buffer is dropped and refilled
from PostgreSQL), then flushed in order after `resumed`, dropping any already
sent. Memory per connection therefore stays bounded however long the replay.

In both modes the next expected ball is always cursor + 1. After an
abnormal close, reconnect with `since` = the last applied `seq`.

## Close codes

| Code | Meaning | Client action |
|---|---|---|
| `1001` | server shutting down | reconnect with `since` |
| `1006` | connection lost / terminated (e.g. missed heartbeat) | reconnect with `since` |
| `1009` | message over 4096 bytes | fix the client |
| `1011` | server-side failure (database unavailable, send failed, or match history that cannot be served) | reconnect with `since`, with backoff; after repeated `1011`s on resume, reconnect **without** `since` (see below) |
| `1013` | too slow (transport buffer over 1 MB, a send stalled, or more than `WS_MAX_RECOVERY_BACKLOG` (1000) balls behind while live), or server busy (too many database reads waiting, or no free database connection) | reconnect with `since`, with **randomized** backoff; the reconnect replays everything missed |
| `4400` | malformed, binary, unexpected or repeated client message (the only accepted one is a single optional auth message) | fix the client |
| `4401` | an optional token was invalid or expired, or expired while connected | reconnect without a token, or with a fresh one |
| `4404` | unknown match | — |
| `4408` | an optional token could not be verified within 5 s | reconnect (with or without the token) |
| `4409` | `since` ahead of the match history | reconnect without `since` |
| `4429` | the token's user already has the maximum number of token-verified connections (default 5) on this server | reconnect without the token, or close other connections |

### Server-side failures (`1011`)

**Transient database outage.** Connections that are already live stay open:
the server keeps retrying (a randomized delay of up to 0.5 s, doubling, capped
at 10 s) and resumes delivery, in order, once PostgreSQL is back. New and
reconnecting clients are not held open the same way:

- If the user lookup for an optional token fails, the connection is closed
  with `1011` at once (verification is not retried).
- Otherwise each database read needed to start the subscription (the
  snapshot, then each replay page) is tried 5 times, waiting a randomized
  delay of up to 0.5, 1, 2 and 4 s in between; if all fail, the connection is
  closed with `1011`, up to about 7.5 s after the read started (plus the
  time the attempts themselves take).
- **No free database connection** is not an outage but overload: such a read
  (or an optional token's lookup) is not retried, and the connection is closed
  with `1013` "server busy" at once, so retries cannot pile onto the pool.
- If the outage also cuts the server's notification listener, new upgrades
  are refused with HTTP `503` instead (see above).

**Unrecoverable failure.** A failure that retrying cannot fix (for example a
stored ball that cannot be read or serialized, or a gap in the history that
persists over 5 consecutive fetches, about 7.5 s) closes **every**
connection of that match on that server with `1011`, rather than leaving
them open with no further balls.

On a resume, the client asks for every ball after its cursor, so a cursor
before such a ball fails again with `1011` on every attempt. If resuming
with the same `since` gets `1011` several times in a row (for example 3,
with backoff), reconnect **without** `since` and start from the `ready`
snapshot. The snapshot does not read past balls, so this skips a bad ball
already in the history: its `lastSeq` becomes the client's cursor, and the
balls the client missed are not replayed. It does **not** help when the
same fault also affects new balls (for example a serialization bug in the
server, or bad data in every new ball) or the match state itself: the fresh
connection then fails with `1011` as well, at the snapshot or at the next
ball, until the server or the data is fixed.

## Heartbeats and limits

- The server pings every **30 s**; a client that has not answered the previous
  ping is terminated. Browsers answer pings automatically.
- Connection limits, per server instance (defaults; configurable, see
  [Production configuration](#production-configuration)). Upgrades in
  progress count as connections. The defaults admit well over the required
  **50 simultaneous clients from one public address**.

  | Limit | Default | Variable | Over the limit |
  |---|---|---|---|
  | connections in total | 1000 | `WS_MAX_CONNECTIONS` | HTTP `503` |
  | anonymous (no verified token), in total | 1000 | `WS_MAX_UNAUTHENTICATED` | HTTP `503` |
  | upgrade attempts per client address per minute, refused ones included | 100 | `WS_MAX_UPGRADES_PER_IP_PER_MINUTE` | HTTP `429` with `Retry-After` |
  | connections per client address | 500 | `WS_MAX_CONNECTIONS_PER_IP` | HTTP `429` |
  | anonymous connections per client address | 500 | `WS_MAX_UNAUTHENTICATED_PER_IP` | HTTP `429` |
  | token-verified connections per user | 5 | `WS_MAX_CONNECTIONS_PER_USER` | closed with `4429` (anonymous ones never count) |

  A **client address** is an IPv4 address, or an IPv6 **/64** prefix (all
  addresses in one /64 share the limits, so rotating addresses within it does
  not help). Equivalent spellings of an IPv6 address are the same address,
  and an IPv4-mapped IPv6 address (`::ffff:a.b.c.d`) counts as the IPv4
  address. The rate limit refills continuously (100 per minute is one attempt
  every 0.6 s, up to 100 at once): 50 clients plus 10 reconnects fit in one
  minute.

  A connection counts until it is fully gone: one being closed still counts
  for up to 5 s (the close handshake), and a dead connection that is never
  closed counts until the heartbeat detects it (up to about 60 s).
- Incoming messages are limited to **4096 bytes**.
- If a client stops reading and the server's send buffer for it exceeds
  **1 MB**, it is closed with `1013`; other clients are unaffected.
- Replays and reads, per instance:
  - A reconnect's replay is **always complete** (no limit), paced by the
    client through the bounded send queue.
  - A **live** client that reads more slowly than the match is played falls
    behind. Once it is more than **1000** balls (`WS_MAX_RECOVERY_BACKLOG`)
    behind the server, it is closed with `1013` instead of being caught up
    by database reads outside the read admission below; its reconnect with
    `since` then replays everything under that admission.
  - Replays read the database in pages of up to 500 balls. Every snapshot and
    every replay page needs one of **8** read permits per instance
    (`WS_MAX_CONCURRENT_DB_READS`); up to **64** more reads wait
    (`WS_MAX_DB_READ_WAITERS`), first come first served, so 50 simultaneous
    snapshots fit (8 + 64 = 72). A connection whose read arrives while the
    queue is full is closed with `1013` ("server busy"); its reconnect with
    `since` continues from the last ball it received. While the queue is
    full, new upgrades are refused with HTTP `503` and `Retry-After: 5`. A
    permit is held only while one read and its serialization run, never
    during a retry delay or while waiting for a slow client.

## Production configuration

### Origins

| Request | Production | Development / test |
|---|---|---|
| no `Origin` header (non-browser clients, the load test) | allowed | allowed |
| `Origin` listed in `WS_ALLOWED_ORIGINS` | allowed | allowed |
| `Origin` on `localhost`, `127.0.0.1` or `[::1]` (http/https, any port) | **refused** (`403`) unless listed | allowed |
| any other `Origin` (including `null`) | refused (`403`) | refused (`403`) |

`WS_ALLOWED_ORIGINS` (comma-separated exact origins, e.g.
`https://app.example.com,https://www.example.com`) is **required** when
`NODE_ENV=production`: the server does not start without it. Origins are
compared exactly (scheme, host and port), so `https://app.example.com.evil.com`
never matches. The Origin check only stops other websites from opening the
socket in a visitor's browser; the endpoint itself is public.

### Client address behind Render's proxy

The per-address limits use the socket's peer address unless
`WS_TRUSTED_PROXY_HOPS` is set (see below). On Render the app is reached
through Render's load balancer, so with the default `0` **every client is
counted under the load balancer's address**: the per-address limits (500
connections, 100 upgrades per minute) then apply to all clients together.
The defaults are sized so this still admits the 50-client test.

Render's documentation does not state how it forwards the client address
(whether it appends to `X-Forwarded-For`, and how many hops). Do not guess:
before setting `WS_TRUSTED_PROXY_HOPS` on Render, deploy once and log or echo
the `X-Forwarded-For` header a known client produces, count the entries
Render appends after the client's own address, and set the variable to that
count (usually `1` if Render appends exactly the client address). Never set it
if the service can also be reached directly. See
[docs/load-test.md](load-test.md) for the full production checklist.

Live updates also need `DIRECT_DATABASE_URL` (a non-pooled connection; see
`server/.env.example`). Without it, every upgrade is refused with `503`.

Connection limits (defaults in the table above; each must be an integer, and
no limit may exceed the one that contains it, or the server does not start):

| Variable | Default | Range |
|---|---|---|
| `WS_MAX_CONNECTIONS` | 1000 | 1–100000 |
| `WS_MAX_UNAUTHENTICATED` | 1000 | 1–100000, at most `WS_MAX_CONNECTIONS` |
| `WS_MAX_CONNECTIONS_PER_USER` | 5 | 1–1000, at most `WS_MAX_CONNECTIONS` |
| `WS_MAX_CONNECTIONS_PER_IP` | 500 | 1–100000, at most `WS_MAX_CONNECTIONS` |
| `WS_MAX_UNAUTHENTICATED_PER_IP` | 500 | 1–100000, at most `WS_MAX_CONNECTIONS_PER_IP` and `WS_MAX_UNAUTHENTICATED` |
| `WS_MAX_UPGRADES_PER_IP_PER_MINUTE` | 100 | 1–10000 |
| `WS_TRUSTED_PROXY_HOPS` | 0 | 0–10 |

Replay and read limits (integers; values above `WS_MAX_CONNECTIONS` are
allowed and simply have no extra effect):

| Variable | Default | Range |
|---|---|---|
| `WS_MAX_RECOVERY_BACKLOG` | 1000 | 1–100000: how far a *live* client may fall behind before it is closed with `1013` (never limits a reconnect's replay) |
| `WS_MAX_CONCURRENT_DB_READS` | 8 | 1–1000 (keep it below `DATABASE_POOL_SIZE`) |
| `WS_MAX_DB_READ_WAITERS` | 64 | 0–10000 |

`WS_MAX_CONCURRENT_DB_READS` and `WS_MAX_DB_READ_WAITERS` replaced
`WS_MAX_CONCURRENT_REPLAYS` and `WS_MAX_REPLAY_WAITERS` (Module 04.7 M3), and
`WS_MAX_RECOVERY_BACKLOG` replaced `WS_MAX_REPLAY_EVENTS` (the reconnect
replay limit was removed: every reconnect is replayed in full); the old
names are no longer read.

**Behind a proxy or load balancer**, set `WS_TRUSTED_PROXY_HOPS` to the
number of proxies in front of the server that append the client address to
`X-Forwarded-For` (usually `1`). With the default `0` the header is
ignored, so every client is counted under the proxy's address and the
per-address limits (500 connections, 100 attempts per minute) apply to **all
clients together**; the server logs a warning once when it receives the
header with `0`. With `H` hops, the client address is the `H`-th entry of
`X-Forwarded-For` from the right (entries further left are written by the
client and never used); if that entry is not an IP address, the proxy's own
address is used. **Never set it when the server can also be reached
directly**: a client connecting directly could then send any
`X-Forwarded-For` and choose the address it is counted under. The
`Forwarded` header is not used.

## Database pools

Each server process has two Prisma connection pools on `DATABASE_URL`, plus
two dedicated connections on `DIRECT_DATABASE_URL`:

| Pool | Used by | Size |
|---|---|---|
| main | HTTP routes, authentication, the feeds (snapshots, replays, live fetches) | `DATABASE_POOL_SIZE` (default **10**) |
| simulator | every simulator operation: persisting balls, recovery, match creation and status | `SIMULATOR_DATABASE_POOL_SIZE` (default **3**) |
| direct | the ball-notification listener and the simulator leadership lock | 2 connections |

| Variable | Default | Range |
|---|---|---|
| `DATABASE_POOL_SIZE` | 10 | 1–100 |
| `DATABASE_POOL_TIMEOUT_SECONDS` | 10 | 1–120: how long a query waits for a free connection before failing |
| `SIMULATOR_DATABASE_POOL_SIZE` | 3 | 1–20 |

- **URL precedence.** The settings are passed to Prisma as the
  `connection_limit` and `pool_timeout` parameters of `DATABASE_URL`. A
  `connection_limit` already in `DATABASE_URL` wins for the main pool only;
  the simulator pool is always `SIMULATOR_DATABASE_POOL_SIZE`. A
  `pool_timeout` in the URL applies to both. The startup log states each
  pool's size and timeout and where they came from; database URLs, hosts and
  credentials are never logged.
- **Isolation.** Simulator writes never wait for realtime reads: a saturated
  main pool cannot delay or fail them.
- **Lazy connections.** A pool opens a connection only when a query needs
  one, up to its size. An instance that never becomes simulator leader opens
  no simulator connection.
- **Realtime reads.** Snapshots and replay pages are admitted under
  `WS_MAX_CONCURRENT_DB_READS` (default 8, see
  [Heartbeats and limits](#heartbeats-and-limits)). Keep it below
  `DATABASE_POOL_SIZE` to leave connections for authentication, HTTP
  requests and the feeds' own fetches.
- **Exhaustion.** A query that waits longer than `DATABASE_POOL_TIMEOUT_SECONDS`
  for a connection, or a transaction that cannot start within its 5 s
  limit, is pool exhaustion: subscribers are shed with `1013` instead of
  retried, the feed's own fetch keeps retrying, and the simulator backs off
  and reloads.
- **Retries.** The retry delays of subscriber reads, feed fetches, listener
  reconnects and the simulator are randomized between 0 and their backoff
  cap (the leadership lock keeps its fixed 1 s reconnect delay), so instances and clients that failed together do not retry
  together. Clients should do the same: after `1013`, `1011`, `1006` or an
  HTTP `503`, wait a random delay (for example up to 1 s, doubling to at most
  30 s, and at least `Retry-After` when present) before reconnecting.

**Total connections.** With `N` instances, at most
`N × (DATABASE_POOL_SIZE + SIMULATOR_DATABASE_POOL_SIZE)` connections through
the pooler (`DATABASE_URL`), of which only the leader's simulator pool is
normally open, and `N × 2` direct connections. With the defaults, 4 instances
use at most 4 × (10 + 3) = 52 pooled and 8 direct connections. On Neon, the
pooled endpoint accepts up to 10,000 client connections but runs at most
about 90% of the compute's `max_connections` queries at once per user and
database; direct connections count against `max_connections` itself.

**Tuning.**
1. Start from the defaults. Raise `DATABASE_POOL_SIZE` only if pool waits
   (`1013` "server busy" without a matching database outage, HTTP 503 with
   `Retry-After`) appear under normal load, and raise
   `WS_MAX_CONCURRENT_DB_READS` with it, keeping a margin of at least 2.
2. Keep `N × (DATABASE_POOL_SIZE + SIMULATOR_DATABASE_POOL_SIZE)` well below
   the database's limit for concurrent queries, and `N × 2` below
   `max_connections` with room for migrations and administration.
3. `SIMULATOR_DATABASE_POOL_SIZE` rarely needs to change: the simulator
   writes one ball at a time; 3 leaves room for its recovery and status
   updates.
4. Lowering `DATABASE_POOL_TIMEOUT_SECONDS` sheds overload sooner; raising it
   makes requests wait longer instead.

## Multiple instances

Each server instance listens for ball notifications on its own connection
and serves its own WebSocket clients from PostgreSQL. A client may reconnect
to any instance with `since`.

Replay limits are per instance too. Connection limits are counted in memory by each instance, not shared: with
`N` instances a user can hold up to `5 × N` connections and an address up
to `20 × N`, with `30 × N` upgrade attempts per minute (less with sticky load
balancing, which keeps a client on one instance). Size the limits per
instance accordingly.
