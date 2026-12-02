/**
 * One-time backfill: auction_lots start_time / end_time (time of day) +
 * extended_end_time  →  start_at / end_at (timestamptz).
 *
 * The lot window is now stored as absolute instants; extensions move end_at in
 * place, so extended_end_time and the time-of-day columns are retired.
 *   start_at = auction_date (IST day) + start_time
 *   end_at   = COALESCE(extended_end_time, auction_date (IST day) + end_time)
 *
 * Idempotent: adds the columns if missing, only fills rows where *_at is NULL.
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

  await db.transaction(async (tx) => {
    await tx.execute(sql`ALTER TABLE auction_lots ADD COLUMN IF NOT EXISTS start_at timestamptz`);
    await tx.execute(sql`ALTER TABLE auction_lots ADD COLUMN IF NOT EXISTS end_at timestamptz`);
    await tx.execute(sql`
      UPDATE auction_lots l
      SET start_at = (a.auction_date::date + l.start_time) AT TIME ZONE 'Asia/Kolkata'
      FROM auctions a
      WHERE a.auction_id = l.auction_id AND l.start_at IS NULL AND l.start_time IS NOT NULL
    `);
    await tx.execute(sql`
      UPDATE auction_lots l
      SET end_at = COALESCE(
            l.extended_end_time,
            (a.auction_date::date + l.end_time) AT TIME ZONE 'Asia/Kolkata'
          )
      FROM auctions a
      WHERE a.auction_id = l.auction_id AND l.end_at IS NULL
        AND (l.end_time IS NOT NULL OR l.extended_end_time IS NOT NULL)
    `);
    const bad = await tx.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n
      FROM auction_lots l JOIN auctions a ON a.auction_id = l.auction_id
      WHERE (l.end_time IS NOT NULL OR l.extended_end_time IS NOT NULL) AND l.end_at IS NULL
         OR l.start_time IS NOT NULL AND l.start_at IS NULL
         OR l.end_at IS DISTINCT FROM COALESCE(
              l.extended_end_time,
              (a.auction_date::date + l.end_time) AT TIME ZONE 'Asia/Kolkata')
    `);
    if ((bad.rows[0]?.n ?? 0) > 0) {
      throw new Error(`Verification failed: ${bad.rows[0]?.n} lots mismatch — rolled back.`);
    }
  });
  console.log("  Done. Verified end_at equals the old effective end for every lot.\n");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
