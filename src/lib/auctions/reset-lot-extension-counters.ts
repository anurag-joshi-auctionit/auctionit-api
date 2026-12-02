import { and, eq, inArray } from "drizzle-orm";
import { formatUtcNow } from "../../shared/date.js";
import { auctionLots } from "../../db/schema/auction-lots.js";
import type { db } from "../../db/index.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Reset a lot's extension counters — the no-bid / last-bid counts and the
 * no-bid stop metadata — when its schedule is changed by an admin, so the
 * edited start/end becomes the fresh baseline for further extensions.
 *
 * Extensions move `ends_at` in place (there is no separate override column), so
 * the edited `ends_at` is already the effective end; only the counters need
 * clearing.
 *
 * Pass "all-active" for every active lot in the auction, or a lotIds list to
 * touch only the lots whose time actually changed.
 */
export async function resetLotExtensionCounters(
  client: typeof db | Tx,
  auctionId: number,
  lotIds: number[] | "all-active",
  userId: number,
): Promise<void> {
  const scope =
    lotIds === "all-active"
      ? eq(auctionLots.isActive, true)
      : and(inArray(auctionLots.id, lotIds), eq(auctionLots.isActive, true));
  await client
    .update(auctionLots)
    .set({
      lastBidExtensionCount: 0,
      noBidExtensionCount: 0,
      noBidExtensionStoppedAt: null,
      noBidExtensionStoppedBy: null,
      updatedAt: formatUtcNow(),
      updatedBy: userId,
    })
    .where(and(eq(auctionLots.auctionId, auctionId), scope));
}
