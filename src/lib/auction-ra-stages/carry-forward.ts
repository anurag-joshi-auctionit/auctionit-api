import {
  AUCTION_RA_STAGE_KEYS,
  type AuctionRaStageKey,
} from "../../db/schema/question-templates.js";

/**
 * Splits shortlisted bidders into those a carry-forward would actually add and
 * those already sitting in the target stage. The second group is reported back
 * as `skipped` rather than treated as an error, which is what makes the action
 * safe to re-run as further bidders are shortlisted.
 */
export function partitionByPresence<T extends { bidderId: number }>(
  candidates: T[],
  presentBidderIds: Set<number>,
): { toPromote: T[]; alreadyPresent: T[] } {
  const toPromote: T[] = [];
  const alreadyPresent: T[] = [];
  for (const candidate of candidates) {
    if (presentBidderIds.has(candidate.bidderId)) alreadyPresent.push(candidate);
    else toPromote.push(candidate);
  }
  return { toPromote, alreadyPresent };
}

/**
 * True when a bidder's presence in `targetStageKey` could only have come from
 * being carried forward — i.e. they entered the RA flow at an earlier stage.
 *
 * A bidder invited *directly* at the target stage owns their place there on
 * their own account, so reversing an earlier stage's shortlist must not take it
 * away. A null entry stage means "joined at the earliest enabled stage", which
 * is never later than the target.
 */
export function enteredBefore(
  entryStage: AuctionRaStageKey | null,
  targetStageKey: AuctionRaStageKey,
): boolean {
  const entryIndex = entryStage ? AUCTION_RA_STAGE_KEYS.indexOf(entryStage) : 0;
  return entryIndex < AUCTION_RA_STAGE_KEYS.indexOf(targetStageKey);
}
