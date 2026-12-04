import {
  invitableBiddersQuerySchema,
  inviteBiddersSchema,
  reopenResponseSchema,
  saveStageSetupSchema,
  saveStagesConfigSchema,
  setStageDecisionSchema,
  stageResponsesListQuerySchema,
} from "../../lib/auction-ra-stages/schemas.js";
import { ErrorBody, OkBody, ValidationErrorBody } from "../common.js";
import { documentRouter } from "../define.js";
import { z } from "../zod.js";
import {
  ActiveRaAuctionList,
  AuctionRaStageInvitableBidderList,
  AuctionRaStageInviteFilterOptions,
  AuctionRaStageInvitedBidderList,
  AuctionRaStageResponseDetail,
  AuctionRaStageCarryForwardResult,
  AuctionRaStageResponseRowList,
  AuctionRaStages,
} from "../responses/auction-ra-stages.js";

// Docs for src/routes/auction-ra-stages.ts — see docs/api/README.md.
const r = documentRouter("/auctions");

const AuctionIdParam = z.object({
  auctionId: z.coerce.number().int().positive().openapi({ example: 1 }),
});
const AuctionIdStageKeyParam = AuctionIdParam.extend({
  stageKey: z.enum(["rfi", "rfp", "rfq"]),
});
const AuctionIdStageKeyBidderIdParam = AuctionIdStageKeyParam.extend({
  bidderId: z.coerce.number().int().positive(),
});
const AuctionIdBidderIdParam = AuctionIdParam.extend({
  bidderId: z.coerce.number().int().positive(),
});

r.get("/ra-stages/active-auctions", {
  summary: "List active RA auctions",
  description: "Returns all published, active reverse auctions that have at least one enabled RA stage.",
  responses: {
    200: ActiveRaAuctionList,
  },
});

r.get("/:auctionId/ra-stages", {
  summary: "Get RA Stages",
  description:
    "Returns the auction's rfi/rfp/rfq stage config, lazily creating the three default rows the first time this is called. Only valid for reverse auctions.",
  params: AuctionIdParam,
  responses: {
    200: AuctionRaStages,
    400: { description: "Auction not found, or not a reverse auction.", schema: ErrorBody },
  },
});

r.put("/:auctionId/ra-stages/config", {
  summary: "Enable/disable RA Stages",
  description:
    "Sets which of rfi/rfp/rfq are enabled for the auction. A stage already published or closed is left untouched.",
  params: AuctionIdParam,
  body: saveStagesConfigSchema,
  responses: {
    200: AuctionRaStages,
    400: { description: "Invalid input, or auction is not a reverse auction.", schema: ValidationErrorBody },
  },
});

r.put("/:auctionId/ra-stages/:stageKey", {
  summary: "Save one stage's setup",
  description:
    "Saves a stage's due-diligence questions and start/end dates. Only allowed while the stage is still draft — status becomes published, then closed, automatically from these dates. There is no manual open/close/reopen action.",
  params: AuctionIdStageKeyParam,
  body: saveStageSetupSchema,
  responses: {
    200: AuctionRaStages,
    400: {
      description: "Invalid input, the stage has already started, or the dates fail validation.",
      schema: ValidationErrorBody,
    },
  },
});

r.get("/:auctionId/ra-stages/invitable-bidders", {
  summary: "List bidders eligible to invite into RA Stages",
  description:
    "Active, verified, non-blocked bidders not already invited to this auction, optionally filtered by material or location.",
  params: AuctionIdParam,
  query: invitableBiddersQuerySchema,
  responses: { 200: AuctionRaStageInvitableBidderList },
});

r.get("/:auctionId/ra-stages/invite-filter-options", {
  summary: "Filter options for the invite dialog",
  description: "Material and location option lists derived from the current pool of invitable bidders.",
  params: AuctionIdParam,
  responses: { 200: AuctionRaStageInviteFilterOptions },
});

r.get("/:auctionId/ra-stages/invited-bidders", {
  summary: "List bidders invited into RA Stages",
  params: AuctionIdParam,
  responses: { 200: AuctionRaStageInvitedBidderList },
});

r.post("/:auctionId/ra-stages/invited-bidders", {
  summary: "Invite bidders into RA Stages",
  description:
    "Invites one or more bidders into rfi/rfp/rfq — never directly into the auction itself — and enqueues an invitation email to each. Idempotent per already-active-invited bidder.",
  params: AuctionIdParam,
  body: inviteBiddersSchema,
  responses: {
    201: OkBody,
    400: { description: "Invalid input, or no stage is available to invite into.", schema: ValidationErrorBody },
  },
});

r.delete("/:auctionId/ra-stages/invited-bidders/:bidderId", {
  summary: "Withdraw an invited bidder",
  description:
    "Deactivates the bidder's RA Stages invitation. Historical responses and answers are kept as an audit trail, not deleted.",
  params: AuctionIdBidderIdParam,
  responses: { 200: OkBody },
});

r.delete("/:auctionId/ra-stages/:stageKey/invited-bidders/:bidderId", {
  summary: "Remove an invited bidder from one stage",
  description:
    "Takes the bidder out of this stage alone, leaving their other stages untouched — unlike withdrawal, which is auction-wide and refuses anyone who has submitted anywhere. Refused once the bidder has submitted to this stage. If no stages remain, the auction invitation is deactivated; otherwise its entry stage moves to the earliest stage the bidder still occupies. This is how a stage holding carried-forward bidders is cleared so it can be skipped.",
  params: AuctionIdStageKeyBidderIdParam,
  responses: {
    200: OkBody,
    400: { description: "Bidder is not in this stage, or has already submitted to it.", schema: ValidationErrorBody },
  },
});

r.get("/:auctionId/ra-stages/:stageKey/responses", {
  summary: "List a stage's bidder responses",
  description: "Paginated, searchable (bidder name), filterable (responseStatus, reviewStatus) and sortable. Defaults to submittedAt ascending, unsubmitted last.",
  params: AuctionIdStageKeyParam,
  query: stageResponsesListQuerySchema,
  responses: { 200: AuctionRaStageResponseRowList, 400: { description: "Invalid query.", schema: ErrorBody } },
});

r.get("/:auctionId/ra-stages/:stageKey/responses/:bidderId", {
  summary: "Get one bidder's response detail for a stage",
  description: "Includes resolved, signed download URLs for any file-upload answers.",
  params: AuctionIdStageKeyBidderIdParam,
  responses: {
    200: AuctionRaStageResponseDetail,
    404: { description: "Stage or response not found.", schema: ErrorBody },
  },
});

r.post("/:auctionId/ra-stages/:stageKey/responses/:bidderId/decision", {
  summary: "Shortlist or reject a bidder's stage response",
  description:
    "Informational only — this never grants or revokes the bidder's ability to bid in the actual auction; attaching bidders to the auction stays a separate, fully manual action in the Attach Bidders tab. Shortlisting does not itself move the bidder on — carrying shortlisted bidders into the next stage is an explicit admin action. Reversing a shortlist does take back a carry-forward the bidder has not yet acted on.",
  params: AuctionIdStageKeyBidderIdParam,
  body: setStageDecisionSchema,
  responses: {
    200: OkBody,
    400: { description: "Rejection reason required when rejecting.", schema: ValidationErrorBody },
    404: { description: "Stage or response not found.", schema: ErrorBody },
  },
});

r.post("/:auctionId/ra-stages/:stageKey/responses/:bidderId/reopen", {
  summary: "Reopen a bidder's submitted stage response",
  description:
    "Lets one bidder edit and resubmit a response they already submitted (RFI, RFP or RFQ quote), overriding the stage window for that bidder only until `reopenUntil`. The submitted answers stay in place as the fallback; the bidder works on a copy. The review decision is reset to pending and the bidder is emailed. If the bidder does not resubmit by the deadline — or the auction closes — the original submission is restored automatically.",
  params: AuctionIdStageKeyBidderIdParam,
  body: reopenResponseSchema,
  responses: {
    200: OkBody,
    400: {
      description:
        "Response is not submitted, the stage is skipped, the deadline is in the past, the bidder was already carried into the next stage, the auction is not published, or the body is invalid.",
      schema: ValidationErrorBody,
    },
    404: { description: "Stage or response not found.", schema: ErrorBody },
  },
});

r.post("/:auctionId/ra-stages/:stageKey/responses/:bidderId/cancel-reopen", {
  summary: "Cancel a reopen and restore the bidder's submission",
  description:
    "Discards the bidder's working copy and puts the response back to `submitted` exactly as it was before the reopen.",
  params: AuctionIdStageKeyBidderIdParam,
  responses: {
    200: OkBody,
    400: { description: "The response is not currently reopened.", schema: ValidationErrorBody },
    404: { description: "Stage or response not found.", schema: ErrorBody },
  },
});

r.post("/:auctionId/ra-stages/:stageKey/carry-forward", {
  summary: "Carry shortlisted bidders forward into this stage",
  description:
    "Creates an `invited` response row in `stageKey` for every bidder shortlisted in the previous enabled stage who is still actively invited, and emails each one. Idempotent: bidders already present are reported as `skipped`, never duplicated or re-emailed. Stages are usually configured one at a time, so this is run once the later stage has been enabled and configured.",
  params: AuctionIdStageKeyParam,
  responses: {
    200: AuctionRaStageCarryForwardResult,
    400: {
      description:
        "Stage is skipped, unpublished or unconfigured, has no earlier enabled stage, or no shortlisted bidders are waiting.",
      schema: ValidationErrorBody,
    },
  },
});
