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
| `503` | live updates unavailable (no ball-notification listener, or it is reconnecting), the server is shutting down, or a connection limit is reached |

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
first ball). No `ready` is sent.

1. `ball` events with `seq` in `(S, H]`, where `H` is the latest persisted ball
   when the reconnect started.
2. `resumed`: `{ "type": "resumed", "matchId", "requestedSince": S, "replayedThroughSeq": H }`.
3. Then live `ball` events from `H+1` on, with no gaps and no repeats.

A `since` greater than the match's latest ball is closed with `4409`.

In both modes the next expected ball is always cursor + 1. After an
abnormal close, reconnect with `since` = the last applied `seq`.

## Close codes

| Code | Meaning | Client action |
|---|---|---|
| `1001` | server shutting down | reconnect with `since` |
| `1006` | connection lost / terminated (e.g. missed heartbeat) | reconnect with `since` |
| `1009` | message over 4096 bytes | fix the client |
| `1011` | server-side failure (database unavailable, send failed, or match history that cannot be served) | reconnect with `since`, with backoff; after repeated `1011`s on resume, reconnect **without** `since` (see below) |
| `1013` | too slow (transport buffer over 1 MB, or a send stalled) | reconnect with `since` |
| `4400` | malformed, binary, unexpected or repeated message | fix the client |
| `4401` | invalid or expired token, or the token expired while connected | get a new token, then reconnect |
| `4403` | not a FAN | — |
| `4404` | unknown match | — |
| `4408` | no auth message within 5 s | reconnect and authenticate promptly |
| `4409` | `since` ahead of the match history | reconnect without `since` |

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
- Connection limits (gateway defaults, `GatewayLimits`): at most **1000**
  connections in total and **100** not yet authenticated, per instance.
  Excess upgrades get HTTP `503`.
- Incoming messages are limited to **4096 bytes**.
- If a client stops reading and the server's send buffer for it exceeds
  **1 MB**, it is closed with `1013`; other clients are unaffected.

## Production configuration

`WS_ALLOWED_ORIGINS` (comma-separated exact origins, e.g.
`https://app.example.com,https://www.example.com`) **must** be set in
production. When it is set, a browser connection whose `Origin` is not listed
is refused with `403`. When it is unset, any origin is accepted and the server
logs a warning at startup. Requests without an `Origin` header (non-browser
clients) are not restricted by it; authentication still applies.

Live updates also need `DIRECT_DATABASE_URL` (a non-pooled connection; see
`server/.env.example`). Without it, every upgrade is refused with `503`.

## Multiple instances

Each server instance listens for ball notifications on its own connection
and serves its own WebSocket clients from PostgreSQL. A client may reconnect
to any instance with `since`.
