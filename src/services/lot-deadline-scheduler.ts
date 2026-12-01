import { sql } from "drizzle-orm";
import { db } from "../db/index.js";

/**
 * Fires the lot-resolution tick (no-bid extend → stagger cascade → auto-close)
 * at the exact instant the soonest open lot ends, instead of waiting for the
 * next blind 2s poll. The poll in index.ts stays as a safety net (missed
 * re-arm, other instances); the tick is idempotent and advisory-locked, so a
 * double fire is harmless.
 *
 * Time is measured DB-side (`clock_timestamp()`), so node/DB clock skew can't
 * shift the fire time.
 */

/** Small cushion so the DB clock is strictly past the end when the tick runs. */
const FIRE_CUSHION_MS = 15;

/** Ignore ends further out than this; the next re-arm / safety poll covers them. */
const MAX_ARM_MS = 5 * 60_000;

export async function msUntilNextLotDeadline(): Promise<number | null> {
  const res = await db.execute<{ ms: string | null }>(sql`
    SELECT (EXTRACT(EPOCH FROM (MIN(e.end_at) - clock_timestamp())) * 1000)::bigint::text AS ms
    FROM (
      SELECT COALESCE(
               l.extended_end_time,
               (a.auction_date::date + l.end_time) AT TIME ZONE 'Asia/Kolkata'
             ) AS end_at
      FROM auction_lots l
      JOIN auctions a ON a.auction_id = l.auction_id
      WHERE l.is_active AND a.is_active AND a.status = 'published'
        AND l.end_time IS NOT NULL
        AND NOT l.is_reopened
    ) e
    WHERE e.end_at > clock_timestamp()
  `);
  const ms = res.rows[0]?.ms;
  return ms == null ? null : Number(ms);
}

export class LotDeadlineScheduler {
  private timer: NodeJS.Timeout | null = null;
  private run: (() => Promise<void>) | null = null;
  private rearming = false;
  private rearmAgain = false;

  /** Register the tick runner and arm for the first time. */
  start(run: () => Promise<void>): void {
    this.run = run;
    void this.rearm();
  }

  /**
   * Re-read the soonest deadline and (re)arm the single timer. Cheap and
   * coalesced: call it after anything that can move an end time.
   */
  async rearm(): Promise<void> {
    if (!this.run) return;
    if (this.rearming) {
      this.rearmAgain = true;
      return;
    }
    this.rearming = true;
    try {
      do {
        this.rearmAgain = false;
        const ms = await msUntilNextLotDeadline().catch((err) => {
          console.error("lot deadline lookup failed", err);
          return null;
        });
        if (this.timer) {
          clearTimeout(this.timer);
          this.timer = null;
        }
        if (ms == null || ms > MAX_ARM_MS) continue;
        this.timer = setTimeout(
          () => {
            this.timer = null;
            const run = this.run;
            if (!run) return;
            // Re-arm for the next deadline once the tick has settled the lot.
            void run().finally(() => void this.rearm());
          },
          Math.max(0, ms) + FIRE_CUSHION_MS,
        );
        this.timer.unref?.();
      } while (this.rearmAgain);
    } finally {
      this.rearming = false;
    }
  }
}

export const lotDeadlineScheduler = new LotDeadlineScheduler();

/** Call after a write that moved a lot's end time (extension, stagger, edit). */
export function notifyLotDeadlinesChanged(): void {
  void lotDeadlineScheduler.rearm();
}
