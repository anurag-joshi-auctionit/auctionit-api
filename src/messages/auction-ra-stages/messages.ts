import type { StageToggleReason } from "../../lib/auction-ra-stages/stage-toggle-gate.js";

export const AuctionRaStagesValidationMessages = {
  STARTS_AT_REQUIRED: "Starts At is required — pick when this stage should open.",
  ENDS_AT_REQUIRED: "Ends At is required — pick when this stage should close.",
  ENDS_AT_BEFORE_STARTS_AT:
    "Ends At must be after Starts At — a stage needs to stay open for some time before it closes.",
  STARTS_AT_IN_PAST:
    "Starts At must be a future date and time — a stage can't be scheduled to open in the past.",
  ENDS_AT_AFTER_AUCTION_START:
    "Ends At must be before the auction starts — every sourcing stage has to finish before bidding begins.",
  STARTS_AT_BEFORE_PREVIOUS_STAGE_ENDS: (previousStageLabel: string) =>
    `Starts At must be on or after ${previousStageLabel}'s Ends At — stages run one after another, never at the same time.`,
  ENDS_AT_AFTER_NEXT_STAGE_STARTS: (nextStageLabel: string) =>
    `Ends At must be on or before ${nextStageLabel}'s Starts At — stages run one after another, never at the same time.`,
  REJECTION_REASON_REQUIRED: "Reason is required.",
  SELECT_AT_LEAST_ONE_BIDDER: "Select at least one bidder.",
  SELECT_ENTRY_STAGE_REQUIRED: "Select an entry stage for Advanced invite.",
} as const;

export const AuctionRaStagesErrorMessages = {
  STAGE_NOT_FOUND: "RA Stage not found.",
  AUCTION_NOT_REVERSE_TYPE: "RA Stages are only available for reverse auctions.",
  AUCTION_NOT_EDITABLE: "RA stages can only be edited while the auction is published.",
  STAGE_LOCKED: "This stage can no longer be edited once it has started.",
  INVITE_NOT_FOUND: "Bidder invitation not found.",
  BIDDER_NOT_INVITED: "Bidder is not invited to this stage.",
  RESPONSE_ALREADY_SUBMITTED: "This stage has already been submitted.",
  STAGE_NOT_OPEN_FOR_SUBMISSION: "This stage is not currently open for submissions.",
  CANNOT_WITHDRAW_SUBMITTED_BIDDER:
    "Cannot withdraw a bidder who has already submitted a response.",
  CANNOT_REMOVE_SUBMITTED_STAGE_RESPONSE:
    "Cannot remove this bidder from the stage — they have already submitted a response to it.",
  ENTRY_STAGE_CLOSED:
    "Cannot invite bidders — the entry stage is closed. Reopen the stage first by updating its Ends At.",
  ENTRY_STAGE_NOT_ENABLED:
    "Cannot invite bidders — this stage is skipped. Enable it in Auction Settings first.",
  ENTRY_STAGE_NOT_PUBLISHED:
    "Cannot invite bidders — the entry stage must be published first.",
  ENTRY_STAGE_NOT_CONFIGURED:
    "Cannot invite bidders — the entry stage is missing a schedule, questions, or lots. Configure it first.",
  CARRY_FORWARD_NO_PREVIOUS_STAGE:
    "There is no earlier enabled stage to carry bidders forward from.",
  CARRY_FORWARD_STAGE_NOT_ENABLED:
    "Cannot carry bidders forward — this stage is skipped. Enable it in Auction Settings first.",
  CARRY_FORWARD_TARGET_CLOSED:
    "Cannot carry bidders forward — this stage has closed. Reopen it first by pushing its Ends At.",
  CARRY_FORWARD_TARGET_NOT_PUBLISHED:
    "Cannot carry bidders forward — this stage must be published first.",
  CARRY_FORWARD_TARGET_NOT_CONFIGURED:
    "Cannot carry bidders forward — this stage is missing a schedule, questions, or lots. Configure it first.",
  CARRY_FORWARD_NO_ELIGIBLE_BIDDERS:
    "No shortlisted bidders are waiting to be carried forward into this stage.",
} as const;

/**
 * Why a sourcing stage can't be switched on or off, keyed by `StageToggleReason`
 * so a new reason is a type error until its wording exists. The admin mirrors
 * these in its own messages file — the reason key is what travels between them.
 */
export const AuctionRaStageToggleMessages: Record<
  StageToggleReason,
  (stageLabel: string, count: number) => string
> = {
  auction_not_editable: (stage) =>
    `${stage} can't be changed on a closed or archived auction.`,
  auction_started: (stage) => `${stage} can't be changed — bidding has already started.`,
  enable_requires_draft_auction: (stage) =>
    `${stage} can't be turned on while the auction is published — unpublish the auction, set ${stage} up, then publish again.`,
  disable_has_submitted: (stage) =>
    `${stage} can't be skipped — bidders have already submitted responses to it.`,
  disable_has_draft: (stage) =>
    `${stage} can't be skipped — a bidder has started answering it. Remove that bidder from ${stage} first, or wait for them to submit.`,
  disable_has_invited: (stage, count) =>
    `${stage} can't be skipped — ${count} invited ${count === 1 ? "bidder is" : "bidders are"} still in it. Remove them from ${stage} first.`,
};
