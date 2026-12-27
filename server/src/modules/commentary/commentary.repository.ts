/**
 * PostgreSQL access for ball commentary (the Commentary table: at most one
 * line per ball, unique on ("matchId", "ballSeq"), with a foreign key to the
 * Ball it describes).
 *
 * saveCommentary is ONE statement: insert the line (ON CONFLICT DO NOTHING,
 * so a second line for the same ball, e.g. from a job finishing on a former
 * leader, is ignored) and, only when a row was inserted,
 * pg_notify('krikbuzz_commentary', {matchId, ballSeq, text}) in the same
 * implicit transaction, delivered only when it commits. Every value is a
 * bind parameter.
 *
 * Commentary is written after the ball's own transaction committed, never
 * inside it: the score update never waits for the AI.
 */
import { randomUUID } from "node:crypto";

/** Fixed channel; written literally in the query below. */
export const COMMENTARY_NOTIFICATION_CHANNEL = "krikbuzz_commentary";

/** A stored commentary line as clients see it. */
export interface CommentaryView {
  matchId: string;
  ballSeq: number;
  text: string;
}

export interface CommentaryDatabase {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
}

export interface CommentaryStore {
  /** "saved" (and notified), or "exists" when the ball already has a line. */
  saveCommentary(line: CommentaryView): Promise<"saved" | "exists">;
  /** Lines for balls fromSeq..toSeq (inclusive) of a match, by seq. */
  loadCommentaryRange(matchId: string, fromSeq: number, toSeq: number): Promise<Map<number, string>>;
}

export function commentaryNotificationPayload(line: CommentaryView): string {
  return JSON.stringify({ matchId: line.matchId, ballSeq: line.ballSeq, text: line.text });
}

export function createCommentaryRepository(db: CommentaryDatabase): CommentaryStore {
  return {
    async saveCommentary(line) {
      const payload = commentaryNotificationPayload(line);
      // pg_notify returns void, which Prisma cannot deserialize: count the notified rows instead.
      const rows = await db.$queryRaw<{ saved: number }[]>`
        WITH inserted AS (
          INSERT INTO "Commentary" ("id", "text", "matchId", "ballSeq")
          VALUES (${randomUUID()}, ${line.text}, ${line.matchId}, ${line.ballSeq}::int)
          ON CONFLICT ("matchId", "ballSeq") DO NOTHING
          RETURNING 1
        )
        SELECT count(*)::int AS "saved"
        FROM inserted
        CROSS JOIN LATERAL pg_notify('krikbuzz_commentary', ${payload}) AS notified`;
      return (rows[0]?.saved ?? 0) > 0 ? "saved" : "exists";
    },

    async loadCommentaryRange(matchId, fromSeq, toSeq) {
      const lines = new Map<number, string>();
      if (toSeq < fromSeq) return lines;
      const rows = await db.$queryRaw<{ ballSeq: number; text: string }[]>`
        SELECT c."ballSeq", c."text" FROM "Commentary" c
        WHERE c."matchId" = ${matchId} AND c."ballSeq" BETWEEN ${fromSeq}::int AND ${toSeq}::int`;
      for (const row of rows) lines.set(row.ballSeq, row.text);
      return lines;
    },
  };
}

/** No commentary at all (tests, or a router built without a store). */
export const NO_COMMENTARY: CommentaryStore = Object.freeze({
  saveCommentary: async () => "exists" as const,
  loadCommentaryRange: async () => new Map<number, string>(),
});
