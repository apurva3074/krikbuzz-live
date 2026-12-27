-- Module 07: send a chat message in ONE round trip.
--
-- Additive: one new function; no table, column, index, constraint or row
-- changes. chat.repository.ts calls it as a single statement:
--
--   SELECT * FROM "krikbuzz_chat_send"($1, $2, $3, $4, $5, $6)
--
-- That statement is its own transaction, so everything below commits or
-- rolls back together: the advisory lock is held until commit, and the
-- notification is delivered only at commit (never after a rollback).
--
-- Why a PL/pgSQL function and not one plain statement: in READ COMMITTED a
-- plain statement reads from the snapshot taken when it started, BEFORE it
-- could wait for the lock, so it could miss the message committed by the
-- send it waited for (duplicate seq, missed duplicate text). In a VOLATILE
-- function every SQL command takes a FRESH snapshot, so the match check,
-- the duplicate check and max("seq") below all see everything committed
-- before the lock was granted.
--
-- Every value comes from a parameter: no dynamic SQL (no EXECUTE).
-- Unqualified names resolve through the caller's search_path, exactly like
-- the application's other queries. Ball and MatchState are never touched.

CREATE FUNCTION "krikbuzz_chat_send"(
  "p_match_id" text,
  "p_user_id" text,
  "p_user_name" text,
  "p_text" text,
  "p_message_id" text,
  "p_duplicate_window_seconds" integer
)
RETURNS TABLE ("result_outcome" text, "result_seq" integer, "result_created_at" timestamp(3))
LANGUAGE plpgsql
VOLATILE
AS $$
DECLARE
  v_status text;
  v_seq integer;
  v_created_at timestamp(3);
BEGIN
  -- 1. Serialize this match's chat writes (other matches, balls and
  --    predictions never wait for this key). Held until commit.
  PERFORM pg_advisory_xact_lock(hashtextextended('krikbuzz_chat:' || "p_match_id", 0));

  -- 2. The match must exist and be LIVE (fresh snapshot, after the lock).
  SELECT m."status"::text INTO v_status FROM "Match" m WHERE m."id" = "p_match_id";
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'match_not_found'::text, NULL::integer, NULL::timestamp(3);
    RETURN;
  END IF;
  IF v_status <> 'LIVE' THEN
    RETURN QUERY SELECT 'not_live'::text, NULL::integer, NULL::timestamp(3);
    RETURN;
  END IF;

  -- 3. The same user's identical text in this match within the window.
  IF EXISTS (
    SELECT 1 FROM "ChatMessage" c
    WHERE c."matchId" = "p_match_id" AND c."userId" = "p_user_id" AND c."text" = "p_text"
      AND c."createdAt" > (CURRENT_TIMESTAMP - make_interval(secs => "p_duplicate_window_seconds"))
  ) THEN
    RETURN QUERY SELECT 'duplicate'::text, NULL::integer, NULL::timestamp(3);
    RETURN;
  END IF;

  -- 4. Gap-free, commit-ordered seq (the unique key is the final guard).
  SELECT COALESCE(max(c."seq"), 0) + 1 INTO v_seq FROM "ChatMessage" c WHERE c."matchId" = "p_match_id";

  -- 5. Persist.
  INSERT INTO "ChatMessage" ("id", "text", "userId", "matchId", "seq")
  VALUES ("p_message_id", "p_text", "p_user_id", "p_match_id", v_seq)
  RETURNING "createdAt" INTO v_created_at;

  -- 6. Notify with the complete message (delivered only when this commits).
  --    createdAt is written as UTC ISO-8601, exactly as the API returns it.
  PERFORM pg_notify(
    'krikbuzz_chat',
    json_build_object(
      'id', "p_message_id",
      'matchId', "p_match_id",
      'seq', v_seq,
      'text', "p_text",
      'createdAt', to_char(v_created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'user', json_build_object('id', "p_user_id", 'name', "p_user_name")
    )::text
  );

  RETURN QUERY SELECT 'created'::text, v_seq, v_created_at;
END;
$$;
