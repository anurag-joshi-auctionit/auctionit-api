import { and, asc, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { auctionRaStageInvitedBidders } from "../../db/schema/auction-ra-stage-invitations.js";
import { auctionRaStageResponses } from "../../db/schema/auction-ra-stage-responses.js";
import { bidders } from "../../db/schema/bidders.js";
import type { AuctionRaStageKey } from "../../db/schema/question-templates.js";
import { ensureStagesExist, lastEnabledStageKey } from "./dto.js";

export type ShortlistedBidder = {
  bidderId: number;
  companyName: string;
};

export type LastStageShortlist = {
  stageKey: AuctionRaStageKey;
  stageStatus: "draft" | "published" | "closed";
  bidders: ShortlistedBidder[];
};

/**
 * Who was shortlisted in the auction's final sourcing stage — the input to
 * blocking their EMD so they can bid in the live reverse auction.
 *
 * This is a pure read: it reports the stage and its status rather than
 * enforcing either, because the only caller
 * (`auctionsService.shortlistedEmdBlockPreview`) owns the attach-side wording
 * for every refusal and throws with it.
 *
 * Returns null when no stage is enabled at all. An enabled stage with nobody
 * shortlisted yields an empty `bidders` array, not null — the dialog shows an
 * empty state for that, which is a different thing from a misconfigured auction.
 */
export async function shortlistedBiddersInLastStage(
  auctionId: number,
): Promise<LastStageShortlist | null> {
  const stageRows = await ensureStagesExist(auctionId);
  const stageKey = lastEnabledStageKey(stageRows);
  if (!stageKey) return null;

  const stage = stageRows.find((r) => r.stageKey === stageKey);
  if (!stage) return null;

  // Shortlisted in the stage AND still actively invited to the auction. The
  // invitation join is what keeps a withdrawn bidder out: their response row
  // survives withdrawal, so filtering on `is_shortlisted` alone would offer
  // them for attachment — and nothing the browser can see would reveal it.
  const rows = await db
    .select({
      bidderId: auctionRaStageResponses.bidderId,
      companyName: bidders.companyName,
    })
    .from(auctionRaStageResponses)
    .innerJoin(bidders, eq(bidders.id, auctionRaStageResponses.bidderId))
    .innerJoin(
      auctionRaStageInvitedBidders,
      and(
        eq(auctionRaStageInvitedBidders.bidderId, auctionRaStageResponses.bidderId),
        eq(auctionRaStageInvitedBidders.auctionId, auctionId),
        eq(auctionRaStageInvitedBidders.isActive, true),
      ),
    )
    .where(
      and(
        eq(auctionRaStageResponses.auctionRaStageId, stage.id),
        eq(auctionRaStageResponses.isShortlisted, true),
      ),
    )
    .orderBy(asc(bidders.companyName));

  return { stageKey, stageStatus: stage.status, bidders: rows };
}
