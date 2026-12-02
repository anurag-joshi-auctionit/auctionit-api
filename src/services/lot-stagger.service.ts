import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { NO_BID_EXTENSION_PENDING } from "../lib/auctions/no-bid-pending-sql.js";
import {
  planCascadeFromAnchor,
  shouldStagger,
  type CascadeLotInput,
  type CascadePlanItem,
} from "../lib/auctions/stagger.js";

const EFFECTIVE_END = sql`l.ends_at`;

export type StaggeredLot = {
  lotId: number;
  auctionId: number;
  oldEndsAt: string;
  newEndsAt: string;
  extendedBySec: number;
};

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

type SiblingRow = {
  id: number;
  display_order: string | null;
  effective_end_ms: string;
  no_bid_pending: boolean;
};

/**
 * Apply sequential stagger cascade from an anchor lot onto later open lots
 * (`end[n] = end[n-1] + interval`). Callers must pass the **post-extension**
 * end so the chain starts from the new end. Called only as a side effect of
 * an actual extension — the no-bid path and the last-bid path — never from a
 * lot merely approaching its own scheduled close.
 */
export async function applyCascadeFromAnchor(
  tx: Tx,
  opts: {
    auctionId: number;
    anchorLotId: number;
    /** Anchor's current (post-extension) effective end, epoch ms. */
    anchorEndMs: number;
    enabled: boolean;
    intervalSec: number;
    /**
     * No-bid tick only: treat siblings that already passed their end but are
     * still no-bid candidates (no bid, within the staleness guard, extensions
     * left) as open, so they chain behind the anchor in the same tick instead
     * of being skipped as "closed" and extended one per 2s tick afterwards.
     */
    includeNoBidPending?: boolean;
  },
): Promise<StaggeredLot[]> {
  if (!shouldStagger(opts.enabled, opts.intervalSec)) return [];

  const siblings = await tx.execute<SiblingRow>(sql`
    SELECT
      l.id,
      l.display_order,
      (EXTRACT(EPOCH FROM (${EFFECTIVE_END})) * 1000)::bigint::text AS effective_end_ms,
      ${NO_BID_EXTENSION_PENDING} AS no_bid_pending
    FROM auction_lots l
    JOIN auctions a ON a.auction_id = l.auction_id
    WHERE l.auction_id = ${opts.auctionId}
      AND l.is_active = true
      AND l.ends_at IS NOT NULL
      -- Reopened lots run on their own end time: never moved by, nor anchoring, the chain.
      AND NOT l.is_reopened
  `);

  const lots: CascadeLotInput[] = siblings.rows.map((r) => ({
    id: r.id,
    displayOrder: r.display_order == null ? null : Number(r.display_order),
    effectiveEndMs: Number(r.effective_end_ms),
    noBidPending: opts.includeNoBidPending === true && r.no_bid_pending === true,
  }));

  const plan = planCascadeFromAnchor({
    enabled: opts.enabled,
    intervalSec: opts.intervalSec,
    anchorLotId: opts.anchorLotId,
    anchorEndMs: opts.anchorEndMs,
    lots,
  });
  if (plan.length === 0) return [];

  return applyCascadePlan(tx, opts.auctionId, plan);
}

async function applyCascadePlan(
  tx: Tx,
  auctionId: number,
  plan: CascadePlanItem[],
): Promise<StaggeredLot[]> {
  const out: StaggeredLot[] = [];
  // One statement for the whole chain (was one round trip per lot), so the
  // cascade cost no longer grows with the number of lots.
  const values = sql.join(
    plan.map(
      (item) =>
        sql`(${item.lotId}::int, ${new Date(item.newEndsAtMs).toISOString()}::timestamptz, ${new Date(item.oldEndsAtMs).toISOString()}::timestamptz)`,
    ),
    sql`, `,
  );
  const updated = await tx.execute<{
    id: number;
    old_end: string;
    new_end: string;
  }>(sql`
    UPDATE auction_lots l
    SET ends_at = v.new_end,
        live_rev = l.live_rev + 1,
        updated_at = now()
    FROM (VALUES ${values}) AS v(id, new_end, old_end)
    WHERE l.id = v.id
    RETURNING l.id,
      to_char(v.old_end AT TIME ZONE 'Asia/Kolkata',
              'YYYY-MM-DD"T"HH24:MI:SS') AS old_end,
      to_char(l.ends_at AT TIME ZONE 'Asia/Kolkata',
              'YYYY-MM-DD"T"HH24:MI:SS') AS new_end
  `);
  const byId = new Map(updated.rows.map((r) => [r.id, r]));
  for (const item of plan) {
    const row = byId.get(item.lotId);
    if (!row) continue;
    out.push({
      lotId: item.lotId,
      auctionId,
      oldEndsAt: row.old_end,
      newEndsAt: row.new_end,
      extendedBySec: item.extendedBySec,
    });
  }

  if (out.length > 0) {
    const values = sql.join(
      out.map(
        (r) =>
          sql`(${r.auctionId}, ${r.lotId}, ${r.oldEndsAt}::timestamp, ${r.newEndsAt}::timestamp, ${r.extendedBySec}, NULL, 'stagger'::lot_extension_reason)`,
      ),
      sql`, `,
    );
    await tx.execute(sql`
      INSERT INTO auction_lot_extensions
        (auction_id, lot_id, old_ends_at, new_ends_at, extended_by_sec, triggered_by_bidder_id, reason)
      VALUES ${values}
    `);
  }
  return out;
}
