import { sql } from "drizzle-orm";
import { db } from "../db/index.js";

export type AuctionVisibility = {
  /** null = all lots (auction-wide map or admin). */
  lotIds: Set<number> | null;
};

const cache = new Map<string, { at: number; value: AuctionVisibility | null }>();
const TTL_MS = 30_000;

function cacheKey(bidderId: number, auctionId: number): string {
  return `${bidderId}:${auctionId}`;
}

/** Drop cached visibility for a bidder (call when maps change). */
export function invalidateBidderVisibility(bidderId: number): void {
  const prefix = `${bidderId}:`;
  for (const key of cache.keys()) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
}

/**
 * Resolve whether a bidder may watch an auction and which lots they may see.
 * Admins pass bidderId=null → full access. Returns null when the bidder is not
 * registered for the auction.
 */
export async function resolveAuctionVisibility(
  auctionId: number,
  bidderId: number | null,
): Promise<AuctionVisibility | null> {
  if (bidderId == null) {
    return { lotIds: null };
  }

  const key = cacheKey(bidderId, auctionId);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;

  // A soft-detached map (emd_released: lot withdrawn, or released at a close
  // and reopened) keeps the bidder registered but hides a still-open lot until
  // they are re-attached. Ended lots stay visible so results remain readable.
  const res = await db.execute<{ lot_id: number | null; hidden: boolean }>(sql`
    SELECT m.lot_id,
           (m.emd_released AND l.ends_at IS NOT NULL AND l.ends_at > now()) AS hidden
    FROM auction_lot_bidder_maps m
    LEFT JOIN auction_lots l ON l.id = m.lot_id
    WHERE m.auction_id = ${auctionId}
      AND m.bidder_id = ${bidderId}
      AND m.is_active = true
  `);

  let value: AuctionVisibility | null = null;
  if (res.rows.length > 0) {
    const hasAuctionWide = res.rows.some((r) => r.lot_id == null);
    value = hasAuctionWide
      ? { lotIds: null }
      : {
          lotIds: new Set(
            res.rows
              .filter((r) => !r.hidden)
              .map((r) => r.lot_id)
              .filter((id): id is number => id != null && id > 0),
          ),
        };
  }

  cache.set(key, { at: Date.now(), value });
  return value;
}
