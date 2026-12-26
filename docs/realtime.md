# Live Match WebSocket (Module 04.6)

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

Any other query parameter is ignored. **Never put the token in the URL**: a
`token` parameter is ignored, and URLs end up in logs.

Refused **before** the WebSocket upgrade, as plain HTTP:

| Status | When |
|---|---|
| `404` | any path other than `/ws` |
| `400` | missing or invalid `matchId` / `since` |
| `403` | `Origin` not in `WS_ALLOWED_ORIGINS` (when configured) |
| `429` | too many upgrade attempts from this client address (with `Retry-After`, in seconds), or too many connections from it (see [Heartbeats and limits](#heartbeats-and-limits)) |
| `503` | live updates unavailable (no ball-notification listener, or it is reconnecting), the server is shutting down, or a server-wide connection limit is reached |

Browsers do not expose the status of a refused upgrade to JavaScript: the
`WebSocket` only reports an error and a `1006` close. Reconnect with backoff
(starting at a few seconds) rather than immediately.

## Authentication

The first message, within **5 seconds** of connecting, must be exactly:

```json
{ "type": "auth", "token": "<JWT from /api/auth/login or /api/auth/signup>" }
```

- Text frame, valid JSON, no other fields. Anything else closes with `4400`.
- Exactly one auth message; any later client message closes with `4400`.
- The token is verified exactly as for the HTTP API (signature, issuer,
  audience, expiry), and the user's **current** role is read from the
  database. Only `FAN` users may subscribe; `ADMIN` is closed with `4403`.
- Nothing is subscribed before authentication succeeds.
- The connection is closed with `4401` when the token expires; reconnect with
  a fresh token (and `since`).

## Messages from the server

All are JSON text frames: `ready`, `resumed` and `ball` (exact fields in
`realtime.messages.ts`). Every ball has a unique, gap-free `seq` per match
that never resets across innings or loops. The client's **cursor** is the
`seq` of the last ball it applied.

### Fresh connection (no `since`)

1. `ready`: a snapshot of the persisted match state after ball `lastSeq`.
2. Then `ball` events with `seq` `lastSeq+1`, `lastSeq+2`, … in order.

### Reconnect (`since=S`)

`since` is the `seq` of the last ball the client applied (`since=0`: from the
first ball). No `ready` is sent, unless the reconnect is too far behind (next section).

1. `ball` events with `seq` in `(S, H]`, where `H` is the latest persisted ball
   when the reconnect started.
2. `resumed`: `{ "type": "resumed", "matchId", "requestedSince": S, "replayedThroughSeq": H }`.
3. Then live `ball` events from `H+1` on, with no gaps and no repeats.

A `since` greater than the match's latest ball is closed with `4409`.

### Reconnect too far behind (more than 1000 balls)

When `H − S` is more than **1000** (`WS_MAX_REPLAY_EVENTS`), nothing is
replayed. The connection continues exactly like a fresh one, starting from the
current snapshot:

1. `ready` with the snapshot at `H` (`lastSeq` = `H`) and an extra field:
   `"resumeRejected": { "requestedSince": S, "reason": "replay_too_large" }`.
2. Then live `ball` events from `H+1` on, with no gaps and no repeats.

The balls in `(S, H]` are **not** sent: replace the client's match state with
the snapshot (as on a fresh connection) and set the cursor to `lastSeq`.
Exactly 1000 behind is still replayed. `resumeRejected` never appears on a
fresh connection's `ready`.

In both modes the next expected ball is always cursor + 1. After an
abnormal close, reconnect with `since` = the last applied `seq`.

## Close codes

| Code | Meaning | Client action |
|---|---|---|
| `1001` | server shutting down | reconnect with `since` |
| `1006` | connection lost / terminated (e.g. missed heartbeat) | reconnect with `since` |
| `1009` | message over 4096 bytes | fix the client |
| `1011` | server-side failure (database unavailable, send failed, or match history that cannot be served) | reconnect with `since`, with backoff; after repeated `1011`s on resume, reconnect **without** `since` (see below) |
| `1013` | too slow (transport buffer over 1 MB, a send stalled, or more than 1000 balls behind while connected), or server busy (too many replays waiting) | reconnect with `since`, with backoff; far behind, the reconnect gets the snapshot (see above) |
| `4400` | malformed, binary, unexpected or repeated message | fix the client |
| `4401` | invalid or expired token, or the token expired while connected | get a new token, then reconnect |
| `4403` | not a FAN | — |
| `4404` | unknown match | — |
| `4408` | no auth message within 5 s | reconnect and authenticate promptly |
| `4409` | `since` ahead of the match history | reconnect without `since` |
| `4429` | this user already has the maximum number of connections (default 5) on this server | do not reconnect at once: close other tabs or connections, or retry with backoff of at least 60 s |

### Server-side failures (`1011`)

**Transient database outage.** Connections that are already live stay open:
the server keeps retrying (backoff doubling from 0.5 s, capped at 10 s) and
resumes delivery, in order, once PostgreSQL is back. New and reconnecting
clients are not held open the same way:

- If the user lookup during authentication fails, the connection is closed
  with `1011` at once (authentication is not retried).
- Otherwise each database read needed to start the subscription (the
  snapshot, then each replay page) is tried 5 times, waiting 0.5, 1, 2 and
  4 s in between; if all fail, the connection is closed with `1011`, at
  least about 7.5 s after the read started (plus the time the attempts
  themselves take).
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
  progress count as connections.

  | Limit | Default | Over the limit |
  |---|---|---|
  | connections in total | 1000 | HTTP `503` |
  | not yet authenticated, in total | 100 | HTTP `503` |
  | upgrade attempts per client address per minute, refused ones included | 30 | HTTP `429` with `Retry-After` |
  | connections per client address | 20 | HTTP `429` |
  | not yet authenticated, per client address | 10 | HTTP `429` |
  | authenticated connections per user | 5 | closed with `4429` after authentication |

  A **client address** is an IPv4 address, or an IPv6 **/64** prefix (all
  addresses in one /64 share the limits, so rotating addresses within it does
  not help). Equivalent spellings of an IPv6 address are the same address,
  and an IPv4-mapped IPv6 address (`::ffff:a.b.c.d`) counts as the IPv4
  address. The rate limit refills continuously (30 per minute is one attempt
  every 2 s, up to 30 at once).

  A connection counts until it is fully gone: one being closed still counts
  for up to 5 s (the close handshake), and a dead connection that is never
  closed counts until the heartbeat detects it (up to about 60 s). A
  connection that was refused after the upgrade (`4401`, `4403`, `4408`,
  `4429`, …) keeps its address's *not yet authenticated* slot until then.
- Incoming messages are limited to **4096 bytes**.
- If a client stops reading and the server's send buffer for it exceeds
  **1 MB**, it is closed with `1013`; other clients are unaffected.
- Replays, per instance:
  - At most **1000** balls are replayed to a reconnect; further behind, it
    gets the snapshot (see [Reconnect too far behind](#reconnect-too-far-behind-more-than-1000-balls)).
  - A client that reads more slowly than the match is played falls behind
    while connected. Once it is more than **1000** balls behind the server,
    it is closed with `1013` instead of being served an ever-growing backlog
    from the database; its reconnect then gets the snapshot.
  - Replays read the database in pages of up to 500 balls. At most **16**
    page reads run at once; up to **64** more wait, first come first served,
    and a replay that needs a page read while the queue is full (on its
    first page or a later one) is closed with `1013` ("server busy"); its
    reconnect with `since` continues from the last ball it received. A slot is held only while a page is read, never while
    waiting for a slow client, so slow clients cannot block other replays.
    Fresh connections, snapshot fallbacks and empty replays need no slot.

## Production configuration

`WS_ALLOWED_ORIGINS` (comma-separated exact origins, e.g.
`https://app.example.com,https://www.example.com`) **must** be set in
production. When it is set, a browser connection whose `Origin` is not listed
is refused with `403`. When it is unset, any origin is accepted and the server
logs a warning at startup. Requests without an `Origin` header (non-browser
clients) are not restricted by it; authentication still applies.

Live updates also need `DIRECT_DATABASE_URL` (a non-pooled connection; see
`server/.env.example`). Without it, every upgrade is refused with `503`.

Connection limits (defaults in the table above; each must be an integer, and
no limit may exceed the one that contains it, or the server does not start):

| Variable | Default | Range |
|---|---|---|
| `WS_MAX_CONNECTIONS` | 1000 | 1–100000 |
| `WS_MAX_UNAUTHENTICATED` | 100 | 1–100000, at most `WS_MAX_CONNECTIONS` |
| `WS_MAX_CONNECTIONS_PER_USER` | 5 | 1–1000, at most `WS_MAX_CONNECTIONS` |
| `WS_MAX_CONNECTIONS_PER_IP` | 20 | 1–100000, at most `WS_MAX_CONNECTIONS` |
| `WS_MAX_UNAUTHENTICATED_PER_IP` | 10 | 1–100000, at most `WS_MAX_CONNECTIONS_PER_IP` and `WS_MAX_UNAUTHENTICATED` |
| `WS_MAX_UPGRADES_PER_IP_PER_MINUTE` | 30 | 1–10000 |
| `WS_TRUSTED_PROXY_HOPS` | 0 | 0–10 |

Replay limits (integers; values above `WS_MAX_CONNECTIONS` are allowed and
simply have no extra effect):

| Variable | Default | Range |
|---|---|---|
| `WS_MAX_REPLAY_EVENTS` | 1000 | 1–100000 |
| `WS_MAX_CONCURRENT_REPLAYS` | 16 | 1–1000 |
| `WS_MAX_REPLAY_WAITERS` | 64 | 0–10000 |

**Behind a proxy or load balancer**, set `WS_TRUSTED_PROXY_HOPS` to the
number of proxies in front of the server that append the client address to
`X-Forwarded-For` (usually `1`). With the default `0` the header is
ignored, so every client is counted under the proxy's address and the
per-address limits (20 connections, 30 attempts per minute) apply to **all
clients together**; the server logs a warning once when it receives the
header with `0`. With `H` hops, the client address is the `H`-th entry of
`X-Forwarded-For` from the right (entries further left are written by the
client and never used); if that entry is not an IP address, the proxy's own
address is used. **Never set it when the server can also be reached
directly**: a client connecting directly could then send any
`X-Forwarded-For` and choose the address it is counted under. The
`Forwarded` header is not used.

## Multiple instances

Each server instance listens for ball notifications on its own connection
and serves its own WebSocket clients from PostgreSQL. A client may reconnect
to any instance with `since`.

Replay limits are per instance too. Connection limits are counted in memory by each instance, not shared: with
`N` instances a user can hold up to `5 × N` connections and an address up
to `20 × N`, with `30 × N` upgrade attempts per minute (less with sticky load
balancing, which keeps a client on one instance). Size the limits per
instance accordingly.
