# 50-client WebSocket load test

Script: `server/loadtest/ws-load-test.ts` (its logic, unit-tested, is in
`ws-load-test.lib.ts`). It uses only the server's public endpoints: it
**never connects to PostgreSQL, never writes anything, and never changes any
server limit**.

## What it does

1. Connects `--clients` (default **50**) **anonymous** clients from this
   machine to `/ws?matchId=<match>` (default `demo`), ramped 20 ms apart.
2. Runs for `--duration` (default **60 s**).
3. At `--disconnect-at` (default 20 s) it closes `--reconnect-clients`
   (default **10**) of them, waits `--offline` (default **10 s**), and
   reconnects each with `since` = the last `seq` that client applied.
4. Closes every connection cleanly (`1000`).
5. Cross-checks every received `seq` against the public
   `GET /api/matches/:id/balls` history (read-only).

Every connection's stream is checked. After `ready` (or a reconnect's
`since`), each `ball` must be exactly cursor + 1. Anything else is reported
as a **duplicate**, a **gap** (missing balls) or an **ordering** error. A
reconnect must replay exactly the balls it missed, then send `resumed` for
the cursor it reached, then continue live. Any close the script did not
initiate is a failure, and so is a run in which no ball arrived (the
simulator is not running on the target).

**Delivery spread.** For each ball received live by at least two clients,
the script records the time between the first and the last client receiving
it. It reports the maximum, p95 and p50 (in ms) and the worst `seq`.
Replayed balls are excluded. All clients run on one machine, so the spread
includes this machine's own scheduling.

The output is a JSON report (also with readiness latency and the load
generator's own memory and CPU). Exit code: `0` passed, `1` failed, `2`
usage error or refused target.

## Running it (manual only: never run automatically)

```bash
cd server
LOADTEST_ALLOWED_HOSTS=krikbuzz-test.onrender.com \
  npm run loadtest:ws -- --base-url https://krikbuzz-test.onrender.com
```

PowerShell:

```powershell
$env:LOADTEST_ALLOWED_HOSTS = "krikbuzz-test.onrender.com"
npm run loadtest:ws -- --base-url https://krikbuzz-test.onrender.com
```

`LOADTEST_ALLOWED_HOSTS` is a comma-separated list of exact hostnames. If it
is unset or empty, or the `--base-url` host is not listed, the script refuses
to run (exit `2`). URLs with credentials are refused. Options:
`--match`, `--clients`, `--duration`, `--reconnect-clients`,
`--disconnect-at`, `--offline`, `--ramp-ms`, `--origin` (sends an `Origin`
header; by default none is sent, like any non-browser client).

## Production configuration required (Render)

**Database schema first.** This repository holds no Render configuration
(no `render.yaml`, Dockerfile or Procfile), so nothing here applies migrations
or seeds automatically. Before (or as the pre-deploy step of) each deploy, run
with a credential allowed to migrate:

1. `npx prisma migrate deploy` applies pending migrations, including
   `20261226090000_add_teams_and_players`, which also inserts the demo teams
   and players and links an existing demo match. The `prisma` CLI is a
   devDependency, so it must be installed in the build environment.
2. Optionally `npm run db:seed:teams` (after `npm run build`). It is
   idempotent and only creates missing demo teams and players. It loads the
   server's full configuration, so the service's environment variables must
   be set.

Build with `npm run build` (it runs `prisma generate`, then `tsc`) and start
with `npm start`. The server needs the generated client at runtime. It is
generated into `src/generated` (git-ignored) on the build machine, and `tsc`
does not copy Prisma's native query engine into `dist/`: the compiled client
loads it from the generator's output directory. Build and run in the same
directory, as a Render web service does, and confirm on the first deploy that
the server starts (this was not verified locally, because starting the server
would run the simulator against a real database).

Set these on the Render service. The script does not set them.

| Variable | Value | Why |
|---|---|---|
| `NODE_ENV` | `production` | enables the production origin rules |
| `WS_ALLOWED_ORIGINS` | the frontend's exact origin(s), e.g. `https://krikbuzz.example.com` | **required** in production (the server does not start without it). Browser connections from other origins get `403`; the load test sends no `Origin` and is unaffected |
| `DATABASE_URL`, `DIRECT_DATABASE_URL` | the production pooled and direct Neon URLs | without `DIRECT_DATABASE_URL` the simulator and listener do not start, and every upgrade gets `503` |
| `JWT_SECRET` | ≥ 32 random characters | required |
| `WS_MAX_CONNECTIONS_PER_IP` | default `500` (leave unset) | ≥ 50 clients from one address |
| `WS_MAX_UNAUTHENTICATED_PER_IP` | default `500` (leave unset) | anonymous clients count here |
| `WS_MAX_UNAUTHENTICATED` | default `1000` (leave unset) | anonymous clients in total |
| `WS_MAX_UPGRADES_PER_IP_PER_MINUTE` | default `100` (leave unset) | 50 connects + 10 reconnects within a minute |
| `WS_MAX_CONCURRENT_DB_READS` / `WS_MAX_DB_READ_WAITERS` | defaults `8` / `64` | 50 simultaneous snapshots fit in 8 + 64 |
| `DATABASE_POOL_SIZE` | default `10` | keep above `WS_MAX_CONCURRENT_DB_READS` |
| `WS_TRUSTED_PROXY_HOPS` | `0` until verified (see below) | |

**Client address on Render.** Render's documentation does not say how it
forwards the client address (whether and how it appends to
`X-Forwarded-For`, or how many hops there are). With `WS_TRUSTED_PROXY_HOPS=0`
(the default, and the only safe value until verified), the server counts
**every client under Render's load-balancer address**. The per-address limits
then apply to all clients together. The defaults above still admit the
50-client test, but they would also cap the whole site at 500 connections
and 100 upgrades per minute. To use real client addresses:

1. Deploy, then make a request from a known address and log the
   `X-Forwarded-For` header the app receives (for example with a temporary
   debug log of that header only; never log other headers).
2. Count the entries that Render appends after the client's own address. If
   the client address is the last entry, that count is `1`.
3. Set `WS_TRUSTED_PROXY_HOPS` to that count, and only if the service cannot
   be reached except through Render's proxy.

The server never trusts `X-Forwarded-For` unless this variable is set. It
then uses the entry that many places from the right, normalizes
IPv4-mapped IPv6 addresses, and groups IPv6 by /64.

**WebSockets on Render.** Render supports inbound WebSockets on web
services, with no fixed maximum duration. Connections close when the instance
is replaced (for example during a deploy). The server's 30 s ping keeps idle
connections alive. Render assigns each WebSocket connection to a random
instance; with more than one instance, see "Multiple instances" in
[realtime.md](realtime.md).
