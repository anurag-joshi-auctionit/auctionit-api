/**
 * One-time backfill: auction_lots start_time / end_time (time of day) +
 * extended_end_time  →  starts_at / ends_at (timestamptz).
 *
 * The lot window is now stored as absolute instants; extensions move ends_at in
 * place, so extended_end_time and the time-of-day columns are retired.
 *   starts_at = auction_date (IST day) + start_time
 *   ends_at   = COALESCE(extended_end_time, auction_date (IST day) + end_time)
 *
 * Idempotent and resumable: adds the columns if missing, fills rows where *_at
 * is NULL in committed batches of BATCH ids (default 2000), then verifies.
 * Run BEFORE deploying the new API and BEFORE `pnpm db:push` drops the old
 * columns (which asks to confirm the data loss — answer yes afterwards).
 *
 * Run:  pnpm db:backfill-lot-timestamps          (dry run: counts + sample)
 *       APPLY=1 pnpm db:backfill-lot-timestamps
 */
import { sql } from "drizzle-orm";
import { db } from "./index.js";

const APPLY = process.env.APPLY === "1" || process.env.APPLY === "true";

async function main() {
  console.log("\n  Lot start/end timestamp backfill\n");

  const legacy = await db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM information_schema.columns
    WHERE table_name = 'auction_lots' AND column_name IN ('start_time', 'end_time')
  `);
  if ((legacy.rows[0]?.n ?? 0) < 2) {
    console.log("  Legacy start_time / end_time columns are gone. Nothing to do.\n");
    return;
  }

  const todo = await db.execute<{ n: number; cross_day: number }>(sql`
    SELECT count(*)::int AS n,
           count(*) FILTER (
             WHERE l.extended_end_time IS NOT NULL
               AND (l.extended_end_time AT TIME ZONE 'Asia/Kolkata')::date
                   <> (a.auction_date::date)
           )::int AS cross_day
    FROM auction_lots l JOIN auctions a ON a.auction_id = l.auction_id
    WHERE l.start_time IS NOT NULL OR l.end_time IS NOT NULL
  `);
  console.log(
    `  Lots with a schedule: ${todo.rows[0]?.n ?? 0}` +
      ` (extended onto another day than auction_date: ${todo.rows[0]?.cross_day ?? 0})`,
  );
  if (!APPLY) {
    console.log("\n  Dry run. Re-run with APPLY=1 to write.\n");
    return;
  }

  // Small committed batches (by id range) instead of one transaction over every
  // lot: a single UPDATE of ~200k rows trips the server's statement_timeout and
  // holds row locks for the whole run. Each batch lifts the timeout for itself
  // only. Idempotent — a re-run (or a crash mid-way) just continues.
  // An earlier revision of this script created the columns as start_at / end_at
  // (already filled on some databases). Rename them in place, keeping the data.
  for (const [oldName, newName] of [
    ["start_at", "starts_at"],
    ["end_at", "ends_at"],
  ] as const) {
    await db.execute(sql.raw(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_name = 'auction_lots' AND column_name = '${oldName}')
           AND NOT EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_name = 'auction_lots' AND column_name = '${newName}')
        THEN ALTER TABLE auction_lots RENAME COLUMN ${oldName} TO ${newName};
        END IF;
      END $$;
    `));
  }
  await db.execute(sql`ALTER TABLE auction_lots ADD COLUMN IF NOT EXISTS starts_at timestamptz`);
  await db.execute(sql`ALTER TABLE auction_lots ADD COLUMN IF NOT EXISTS ends_at timestamptz`);

  const range = await db.execute<{ lo: number | null; hi: number | null }>(
    sql`SELECT min(id)::int AS lo, max(id)::int AS hi FROM auction_lots`,
  );
  const lo = range.rows[0]?.lo ?? 0;
  const hi = range.rows[0]?.hi ?? 0;
  const BATCH = Number(process.env.BATCH ?? 2000);
  let filled = 0;
  for (let from = lo; from <= hi; from += BATCH) {
    const to = from + BATCH - 1;
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = 0`);
      const r = await tx.execute(sql`
        UPDATE auction_lots l
        SET starts_at = CASE
              WHEN l.starts_at IS NULL AND l.start_time IS NOT NULL
              THEN (a.auction_date::date + l.start_time) AT TIME ZONE 'Asia/Kolkata'
              ELSE l.starts_at END,
            ends_at = CASE
              WHEN l.ends_at IS NULL AND (l.end_time IS NOT NULL OR l.extended_end_time IS NOT NULL)
              THEN COALESCE(
                     l.extended_end_time,
                     (a.auction_date::date + l.end_time) AT TIME ZONE 'Asia/Kolkata')
              ELSE l.ends_at END
        FROM auctions a
        WHERE a.auction_id = l.auction_id
          AND l.id BETWEEN ${from} AND ${to}
          AND ((l.starts_at IS NULL AND l.start_time IS NOT NULL)
            OR (l.ends_at IS NULL AND (l.end_time IS NOT NULL OR l.extended_end_time IS NOT NULL)))
      `);
      filled += r.rowCount ?? 0;
    });
    if (((from - lo) / BATCH) % 25 === 0) {
      console.log(`  ... id ${from}/${hi}, filled so far: ${filled}`);
    }
  }

  const bad = await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = 0`);
    return tx.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n
      FROM auction_lots l JOIN auctions a ON a.auction_id = l.auction_id
      WHERE ((l.end_time IS NOT NULL OR l.extended_end_time IS NOT NULL) AND l.ends_at IS NULL)
         OR (l.start_time IS NOT NULL AND l.starts_at IS NULL)
         OR l.ends_at IS DISTINCT FROM COALESCE(
              l.extended_end_time,
              (a.auction_date::date + l.end_time) AT TIME ZONE 'Asia/Kolkata')
    `);
  });
  if ((bad.rows[0]?.n ?? 0) > 0) {
    throw new Error(
      `Verification failed: ${bad.rows[0]?.n} lots mismatch. The new columns are additive; fix and re-run (nothing old was touched).`,
    );
  }
  console.log("  Done. Verified ends_at equals the old effective end for every lot.\n");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
