/** Why a stage's enabled flag cannot be flipped, or `null` when it can. */
export type StageToggleReason =
  | "auction_not_editable"
  | "auction_started"
  | "disable_has_submitted"
  | "disable_has_draft"
  | "disable_has_invited";

export type StageToggleFacts = {
  auctionStatus: string;
  /** `now >= auctionStartsAt` — bidding has begun, so the flow is history. */
  biddingStarted: boolean;
  /** Counts for THIS stage only. A bidder sitting in RFP must never block RFQ. */
  invitedCount: number;
  draftCount: number;
  submittedCount: number;
};

/**
 * The one rule for turning a sourcing stage on or off.
 *
 * Enabling is allowed before and after publish (until bidding starts).
 * Disabling stays open after publish — but only while the stage is empty. The
 * counts are deliberately per-stage so the admin can always clear the block by
 * removing those bidders from that one stage.
 */
export function stageToggleBlock(
  facts: StageToggleFacts,
  next: boolean,
): StageToggleReason | null {
  if (facts.auctionStatus !== "draft" && facts.auctionStatus !== "published") {
    return "auction_not_editable";
  }
  // Only meaningful once the auction is out there. A draft's start time is
  // still being worked on and may well sit in the past mid-setup; that is no
  // reason to freeze a flow nobody can see yet.
  if (facts.auctionStatus === "published" && facts.biddingStarted) {
    return "auction_started";
  }

  if (next) return null;

  if (facts.submittedCount > 0) return "disable_has_submitted";
  if (facts.draftCount > 0) return "disable_has_draft";
  if (facts.invitedCount > 0) return "disable_has_invited";
  return null;
}
