# Authentication & Authorization (Module 02)

Server: `server/`. All commands below are run from the `server/` directory.

## Overview

| Endpoint | Access | Success |
|---|---|---|
| `POST /api/auth/signup` | public | `201 { token, user }` |
| `POST /api/auth/login` | public | `200 { token, user }` |
| `GET /api/auth/me` | any authenticated user | `200 { user }` |
| `GET /api/admin/*` | `ADMIN` only (router-level guard) | per route |
| `GET /api/health` | public | `200 { status: "ok" }` |

`user` is always exactly `{ id, name, email, role, createdAt }`. Tokens are
HS256 JWTs valid for `JWT_EXPIRES_IN` (default `24h`, the product decision)
and carry only the user id. The role is read from the database on every request, so role changes take
effect immediately, even for tokens issued earlier.

Errors use `{ "error": { "code", "message", "details"? } }`:
`401 UNAUTHENTICATED` (no / invalid / expired token), `401 INVALID_CREDENTIALS`
(login), `403 FORBIDDEN` (authenticated, wrong role), `409 EMAIL_IN_USE`,
`429 TOO_MANY_REQUESTS` (login, with `Retry-After`), `400 VALIDATION_ERROR` /
`INVALID_JSON`, `500 INTERNAL_ERROR`.

## Failed-login rate limiting

`POST /api/auth/login` counts attempts that did not succeed in three
fixed-window counters, in memory, per server instance
(`src/modules/auth/auth.rate-limit.ts`):

| Counter | Setting | Default |
|---|---|---|
| email + client address | `LOGIN_MAX_FAILURES_PER_EMAIL_AND_IP` | 5 |
| client address (any email) | `LOGIN_MAX_FAILURES_PER_IP` | 100 |
| email (any address) | `LOGIN_MAX_FAILURES_PER_EMAIL` | 50 |
| window | `LOGIN_FAILURE_WINDOW_SECONDS` | 900 |

- A counter at its limit answers `429 TOO_MANY_REQUESTS` with `Retry-After`
  (seconds until its window ends) — also for the right password — before any
  database read, identically for registered and unknown emails.
- Every attempt is reserved before the password check, so concurrent requests
  cannot exceed a limit. A wrong password keeps it; a validation error (400)
  or a server error does not count.
- A successful login clears the email + address and email counters. It does
  not reset the address counter, so a valid account cannot be used to launder
  failed attempts against others.
- The client address is the one the WebSocket limits use
  (`realtime.client-address.ts`): the socket peer, or the `X-Forwarded-For`
  entry chosen by `WS_TRUSTED_PROXY_HOPS`. IPv6 is grouped by /64.
- Signup has no per-address limit (by decision).
- Limitations: counters are per instance and lost on restart; with N
  instances a client gets up to N × the limits. Memory is bounded (at most
  100 000 counters; the oldest are dropped first).

## Frontend

The client keeps the access token in `localStorage` (`krickbuzz.accessToken`)
and sends it as `Authorization: Bearer` on every API request
(`client/src/api/client.ts`). There are no refresh tokens: after 24 hours (or
any `401` for a request that carried the token) the token is removed and the
user logs in again. Logout only removes the token. On startup a stored token
is checked with `GET /api/auth/me`; a `401` removes it, while a network or
server error keeps it and offers a retry. Live match viewing (REST and the
WebSocket) never requires an account, and logging in or out never restarts the
live WebSocket session.

New accounts are always `FAN`: signup never writes the `role` column, so
the database default (`'FAN'`, set in the init migration) assigns it, and a
client-supplied `role` (or any unknown field) is stripped by validation.
There is **no HTTP endpoint** that grants `ADMIN`; use the CLI below.

## Promoting a user to ADMIN

```bash
npm run build                      # compiles src/scripts/promote-admin.ts → dist/
npm run admin:promote -- --email <email> --confirm-database <database-name> --confirm-host <hostname>
```

During local development, without building:

```bash
npm run admin:promote:dev -- --email <email> --confirm-database <database-name> --confirm-host <hostname>
```

`admin:promote` runs the compiled JavaScript with plain Node, so it works in a
production install without dev dependencies (`tsx` is dev-only). Configuration
comes from the same validated loader as the server: real environment
variables, falling back to `server/.env`. A production deployment must
therefore provide the production `DATABASE_URL` (and the other required
variables) in the environment where the command runs. With
`NODE_ENV=production` that includes `WS_ALLOWED_ORIGINS`: the CLI loads
the same validated production configuration as the server, which refuses
to load without it, even though the CLI itself opens no WebSocket.

### Step 1 — confirm the target database

Run the command **without** the confirmation flags first. Nothing is
changed; the CLI prints which database it would modify (database name,
hostname and explicit port only — never credentials):

```text
$ npm run admin:promote -- --email apurva@example.com
[admin:promote] Target database: "<database-name>" on host <hostname>
[admin:promote] Refusing to run: confirmation of both the database name and host is required. No changes made.
[admin:promote] If this is the intended database, re-run with: --confirm-database <database-name> --confirm-host <hostname>
```

Check that the database name **and** hostname are the environment you
intend. Both are required because different environments can share a
database name (every Neon project's default database is `neondb`). Do not
assume the development database is the production database.

### Step 2 — promote

```text
$ npm run admin:promote -- --email apurva@example.com --confirm-database <database-name> --confirm-host <hostname>
[admin:promote] Target database: "<database-name>" on host <hostname>
[admin:promote] Promoted apurva@example.com (id <uuid>): FAN -> ADMIN.
```

`--confirm-host` is the hostname exactly as printed: lower-case, without
port, credentials or `postgresql://`. With Neon, the pooled (`-pooler`) and
direct hostnames are different values — confirm the one shown.

The email is trimmed and lower-cased like signup/login. Only the `role`
column is written (Prisma also updates `updatedAt`), and only if the user is
still `FAN` at that moment. The CLI selects only `{ id, role }` from the
user, for the lookup and for the update's result: it never reads or prints
the password hash or any other account field (messages name the user by the
`--email` given).

### Results and exit codes

| Situation | Output (abridged) | Exit |
|---|---|---|
| FAN promoted | `Promoted … FAN -> ADMIN.` | `0` |
| Already ADMIN | `… is already ADMIN. No changes made.` | `0` |
| `--help` | usage | `0` |
| No such user | `Error: no user found with email … No changes made.` | `1` |
| Database error / unreachable | `Error: database operation failed: <error class (code)>.` | `1` |
| Invalid configuration | `Invalid environment configuration: - <KEY> <rule>` | `1` |
| Missing / invalid `--email`, unknown or repeated option | `Error: …` + usage | `2` |
| Missing `--confirm-database` and/or `--confirm-host` | `Refusing to run: confirmation of both the database name and host is required.` | `2` |
| `--confirm-database` ≠ target name (exact, case-sensitive) | `Refusing to run: --confirm-database does not match the target …` | `2` |
| `--confirm-host` ≠ target hostname (exact) | `Refusing to run: --confirm-host does not match the target …` | `2` |

No database query is made before both confirmations match. Supplied
confirmation values are never echoed; the output only names which flag
failed. The connection is
closed on every path. Errors print the error class and Prisma code only, never
connection strings, passwords or the JWT secret.

### Step 3 — verify the role

Log in as the promoted user (or reuse an existing token) and call:

```bash
curl -H "Authorization: Bearer <token>" http://localhost:4000/api/auth/me
# → { "user": { …, "role": "ADMIN", … } }
curl -H "Authorization: Bearer <token>" http://localhost:4000/api/admin/test
# → 200 { "status": "ok", "access": "admin" }   (a FAN receives 403 FORBIDDEN)
```

To demote, there is currently no CLI; it must be done by an operator directly
in the database (see limitations).

## Testing

- `npm run test:unit` — no database (Prisma mocked or unreachable placeholder).
- `npm run test:integration` — **only** against the database in
  `server/.env.test`. A guard enforces all of the following before any test
  runs, in every test worker, before every table reset and before
  `npm run db:deploy:test` (which applies migrations to it):
  - the database name ends in `_test` and is not the development database;
  - `TEST_DATABASE_EXPECTED_HOST` (required in `server/.env.test`) is set to
    a bare hostname, and the test URLs (`DATABASE_URL` and
    `DIRECT_DATABASE_URL`) are on exactly that host;
  - `TEST_DATABASE_PROTECTED_HOSTS` (required, comma-separated hostnames of
    the development and production databases) is set, and the expected test
    host is none of them, nor the host of the development URLs in
    `server/.env`.

  Hosts are compared case-insensitively, with Neon's `-pooler` suffix
  removed. Missing values fail closed (no test runs). Error messages name
  only database names, never hosts or credentials.

  **What this proves:** destructive test operations target the host you
  declared as the test host, which is not one you declared or configured as
  development or production. On Neon, a hostname identifies one compute
  endpoint, which belongs to one branch. **What it does not prove:** that the
  declared host really is your test branch, that the protected list is
  complete, or anything about the data. Check the endpoint in the Neon
  console when you set these values.

## Known limitations / deferred security work

1. **Login rate limiting is per instance and in memory** (see above); signup
   is deliberately not limited per address.
2. **No token revocation.** A stolen token remains valid until it expires
   (≤ 24h); deleting the user or changing their role takes effect immediately,
   but logout is client-side only. No refresh tokens. The token lives in
   `localStorage`, readable by any script on the page (an XSS would expose
   it) — the accepted trade-off of the chosen architecture.
3. **Signup reveals whether an email is registered** (`409 EMAIL_IN_USE`) —
   an accepted trade-off. Login does not reveal it (identical 401 and timing).
4. **Email uniqueness relies on application lower-casing.** The database
   index on `email` is case-sensitive; every write path must use the shared
   email schema. A case-insensitive index (e.g. on `lower(email)` or `citext`)
   would enforce it in the database.
5. **CLI confirmation guards against mistakes, not malice.** Anyone with
   access to a `DATABASE_URL` can read the name and host from it; the
   confirmations only prevent promoting in the wrong environment by accident.
6. **No audit trail** for promotions beyond the CLI's console output, and no
   demotion CLI.
7. **JWT secret rotation** invalidates all tokens at once (single secret,
   no key id). Secret strength is checked by length only (≥ 32 characters).
8. Passwords are not Unicode-normalised: visually identical passwords typed in
   different normalisation forms are treated as different.
