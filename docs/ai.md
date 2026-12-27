# AI features

Three features use an LLM: **ball commentary**, **chat moderation** and
**Ask the Match**. The provider is Anthropic (Claude), through the official
`@anthropic-ai/sdk`.

## Setup

| Setting | Default | Meaning |
|---|---|---|
| `ANTHROPIC_API_KEY` | unset | The API key. Without it AI is off. Never logged. |
| `AI_PROVIDER` | `anthropic` with a key, else `off` | `anthropic`, `fake` (offline canned answers for local development) or `off` |
| `AI_MODEL` | `claude-opus-5-6` | Model id for every feature |
| `AI_TIMEOUT_MS` | `20000` | Per-attempt request timeout |
| `AI_MAX_RETRIES` | `2` | SDK retries (connection errors, 408/409/429, 5xx) with backoff |
| `AI_MODERATION_DEADLINE_MS` | `10000` | Overall deadline for checking one chat message, retries included |

The startup log has one `[ai]` line saying which provider is active (never
the key). Claude Opus 5.6 requires your organization's 30-day data retention
setting; under zero data retention, set `AI_MODEL=claude-opus-5-5`.

With AI off: no commentary is written, chat is not moderated, and
`POST /api/matches/:id/ask` answers `503 AI_UNAVAILABLE`. Everything else
works unchanged.

## AI client (`server/src/modules/ai`)

One interface, `AiClient.generate(request)`: a stable system prompt, a
request-specific prompt, a Zod schema for the output, `maxTokens`, an effort
level, and an optional overall deadline and abort signal. It returns output
validated against the schema, or throws `AiError` with a code only
(`TIMEOUT`, `RATE_LIMITED`, `UNAVAILABLE`, `REFUSED`, `INVALID_OUTPUT`,
`ABORTED`): no provider text, prompt or key ever reaches a log or a client.

- `ai.anthropic.ts`: structured outputs (`beta.messages.parse` with the Zod
  schema), the SDK's own timeout and retries, server-side refusal fallbacks
  (`fallbacks: "default"`). Output that was cut off, refused, or never
  matched the schema is discarded, never partially used.
- `ai.fake.ts`: deterministic and in-process, for tests (a handler per task;
  output validated against the same schema; deadlines honoured, so a handler
  that never settles behaves like a hung provider) and for `AI_PROVIDER=fake`.

## Ball commentary

`simulator.orchestrator.ts` calls `onDeliveryPersisted(delivery)` after each
ball's transaction committed, so its `ball` notification is already on its
way. That hook only enqueues a job (`commentary.queue.ts`): synchronous,
never throws, never awaited. The job runs later:

1. names of the ball's players;
2. one AI call (effort `low`) that phrases only the facts of the delivery
   (the prompt holds the outcome and the score after it);
3. the line is cleaned (one line, at most 280 characters);
4. `saveCommentary`: one statement that inserts into `Commentary` (unique per
   ball, so a duplicate is ignored) and `pg_notify('krikbuzz_commentary', …)`
   in the same transaction;
5. every instance's listener turns the notification into a
   `{ "type": "commentary", matchId, ballSeq, text }` WebSocket event.

The score update never waits for any of this. The queue runs at most 2 jobs
at once and holds at most 20; when full it drops the oldest waiting ball. A
failed or timed-out job (30 s deadline) is logged and dropped. Only the
simulator leader generates commentary.

Clients show lines in the ball-by-ball feed. Lines missed while disconnected
come from `GET /api/matches/:id/balls` (each ball's `commentary`), which the
client re-reads for recent balls whenever its connection goes live.

## Chat moderation

`POST /api/matches/:id/chat` runs, in order: validation, authentication, the
rate limit, **moderation**, then the send. The moderator (effort `low`) gets
the message between `<message>` tags, as data, and returns
`{ allowed, category, reason }`. A rejected message answers
`422 MESSAGE_REJECTED` with the reason (cleaned and bounded, or a fixed text
when the model gives none) and is never stored or broadcast. If moderation
fails or passes its deadline, the send fails closed with
`503 MODERATION_UNAVAILABLE` and nothing is saved. The chat UI shows the
reason under the composer and keeps the text so it can be edited.

## Ask the Match

`POST /api/matches/:id/ask` (authenticated, rate limited per user):

1. **Facts.** `match.stats.ts` computes every fact from persisted data: the
   current loop's balls, the `MatchState` (authoritative for the score in
   progress), players, teams and the latest result. Each fact has a stable
   key, a label and a value.
2. **Phrasing.** The AI (effort `medium`) gets the facts and the question
   (as data) and returns `{ answerable, answer, usedFacts }`. It is told to
   copy numbers exactly and never calculate.
3. **Verification.** Every number in the answer (digits, and number words
   such as "twelve") must appear in a fact value or in the question, and
   every cited key must exist. Otherwise the answer is replaced by a fixed
   refusal (`UNVERIFIED`). Questions the facts don't cover get
   `UNANSWERABLE`; a match without live data gets `NO_DATA`, without an AI
   call.

The UI shows the answer with the facts it used, or the refusal.

## Tests

All AI tests use the fake client; none call the network.

- `tests/unit/ai.commentary.test.ts`: balls keep their 2.5 s cadence while
  every AI call hangs; commentary is queued only after the ball committed;
  failures, timeouts and a full queue never throw.
- `tests/unit/ai.moderation.test.ts`: abusive messages get 422 with the
  reason and are never saved; moderation runs before saving; failures fail
  closed with 503.
- `tests/unit/ai.ask.test.ts`: facts agree with the state; invented numbers
  (digits or words) and unknown fact keys are refused; a property test over
  300 random model answers checks that no returned answer has a number
  outside the facts.
- `tests/unit/ai.client.test.ts`: the Anthropic client against a stubbed SDK
  (request shape, stop reasons, error mapping, deadline), the fake, and the
  configuration rules.
- `tests/integration/ai.integration.test.ts`: commentary insert + NOTIFY,
  commentary in the ball history, and the stats reads, on the test database.
