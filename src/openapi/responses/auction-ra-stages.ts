import { paginated } from "../common.js";
import { z } from "../zod.js";

// Mirrors AuctionRaStageDto / AuctionRaStagesDto in services/auction-ra-stages/dto.ts.

const QuestionOption = z.object({ value: z.string() });

const QuestionFileUpload = z.object({
  allowedFileTypes: z.array(z.string()),
  maxFileSizeMb: z.number().int().nullable(),
  maxFileSizeMbByType: z
    .record(z.string(), z.number().int())
    .describe("Effective limit in MB per allowed file type: the Masters limit, tightened by maxFileSizeMb."),
});

const AuctionRaStageQuestion = z
  .object({
    id: z.string(),
    question: z.string(),
    answerType: z.string(),
    weight: z.number().int(),
    required: z.boolean(),
    options: z.array(QuestionOption),
    fileUpload: QuestionFileUpload,
  })
  .openapi("AuctionRaStageQuestion");

export const AuctionRaStageToggle = z
  .object({
    canEnable: z.boolean(),
    canDisable: z.boolean(),
    blockedReason: z
      .enum([
        "auction_not_editable",
        "auction_started",
        "disable_has_submitted",
        "disable_has_draft",
        "disable_has_invited",
      ])
      .nullable()
      .openapi({ description: "Why the move this stage can actually make — turning it off if it is on, on if it is off — is refused. Null when it is allowed." }),
    invitedCount: z.number(),
    draftCount: z.number(),
    submittedCount: z.number(),
  })
  .openapi({ description: "Whether this stage's enabled flag can still be flipped. Counts are for this stage alone, so a bidder sitting in another stage never blocks it." })
  .openapi("AuctionRaStageToggle");

export const AuctionRaStage = z
  .object({
    key: z.enum(["rfi", "rfp", "rfq"]),
    enabled: z.boolean(),
    status: z
      .enum(["draft", "published", "closed"])
      .openapi({ description: "Mirrors the auction's own status model, set automatically by a background tick from startsAt/endsAt — no manual open/close/reopen exists." }),
    startsAt: z.string().nullable(),
    endsAt: z.string().nullable(),
    publishedAt: z.string().nullable(),
    closedAt: z.string().nullable(),
    questions: z.array(AuctionRaStageQuestion),
    lineItems: z
      .array(z.unknown())
      .openapi({ description: "Always empty — RFQ line items are read from the auction's real lots instead." }),
    toggle: AuctionRaStageToggle,
  })
  .openapi("AuctionRaStage");

export const AuctionRaStages = z
  .object({ rfi: AuctionRaStage, rfp: AuctionRaStage, rfq: AuctionRaStage })
  .openapi("AuctionRaStages");

export const AuctionRaStageResponseRow = z
  .object({
    bidderId: z.number().int(),
    bidderName: z.string(),
    status: z.enum(["invited", "draft", "submitted"]),
    submittedAt: z.string().nullable(),
    answered: z.number().int(),
    requiredAnswered: z.number().int(),
    isShortlisted: z
      .boolean()
      .nullable()
      .openapi({ description: "Informational only — never grants or revokes the bidder's ability to bid in the actual auction." }),
    rejectionReason: z.string().nullable(),
    reopenUntil: z.string().nullable().openapi({
      description:
        "Deadline of an active admin reopen; null otherwise. While set, the response is a draft the bidder may edit and resubmit.",
    }),
    reopenCount: z.number().int().openapi({ description: "How many times this response has been reopened." }),
  })
  .openapi("AuctionRaStageResponseRow");

export const AuctionRaStageResponseRowList = paginated(AuctionRaStageResponseRow, {
  summary: z
    .object({
      invited: z.number().int(),
      submitted: z.number().int(),
      shortlisted: z.number().int(),
    })
    .openapi({ description: "Whole-stage tallies, unaffected by search and filters." }),
}).openapi("AuctionRaStageResponseRowList");

const AuctionRaStageAnswerFile = z.object({
  fileName: z
    .string()
    .openapi({ description: "The bidder's own filename, as uploaded." }),
  storageFileName: z
    .string()
    .openapi({ description: "Name of the stored R2 object (a UUID once submitted)." }),
  url: z.string().openapi({ description: "Presigned GET URL, valid for one hour." }),
});

const AuctionRaStageAnswerValue = z.union([
  z.string(),
  z.array(z.string()),
  z.array(AuctionRaStageAnswerFile),
  z.null(),
]);

const AuctionRaStageAnswer = z
  .object({ questionId: z.string(), value: AuctionRaStageAnswerValue })
  .openapi("AuctionRaStageAnswer");

const AuctionRaStageLotQuote = z
  .object({
    lotId: z.number().int(),
    lotNumber: z.string().nullable(),
    materialName: z.string().nullable(),
    quantity: z.string().nullable(),
    uom: z.string().nullable(),
    quotedAmount: z.string().nullable(),
  })
  .openapi("AuctionRaStageLotQuote");

const AuctionRaStageResponseReopenLog = z
  .object({
    event: z.enum(["reopened", "reopen_cancelled", "reopen_expired", "resubmitted"]),
    reason: z.string().nullable(),
    reopenUntil: z.string().nullable(),
    previousSubmittedAt: z.string().nullable(),
    actorName: z
      .string()
      .nullable()
      .openapi({ description: "The admin behind the event; null when the bidder or the system caused it." }),
    createdAt: z.string(),
  })
  .openapi("AuctionRaStageResponseReopenLog");

export const AuctionRaStageResponseDetail = AuctionRaStageResponseRow.extend({
  reopenHistory: z.array(AuctionRaStageResponseReopenLog).openapi({ description: "Newest first." }),
  answers: z.array(AuctionRaStageAnswer),
  lots: z.array(AuctionRaStageLotQuote).openapi({
    description: "RFQ lot-level quotes. Empty for RFI/RFP.",
  }),
}).openapi("AuctionRaStageResponseDetail");

export const AuctionRaStageInvitableBidder = z
  .object({
    bidderId: z.number().int(),
    companyName: z.string(),
    materials: z.array(z.string()),
    city: z
      .string()
      .nullable()
      .openapi({ description: "The bidder's location, for filtering the invite list by several locations at once." }),
  })
  .openapi("AuctionRaStageInvitableBidder");

export const AuctionRaStageInvitableBidderList = z
  .array(AuctionRaStageInvitableBidder)
  .openapi("AuctionRaStageInvitableBidderList");

const FilterOption = z.object({ value: z.string(), label: z.string() });

export const AuctionRaStageInviteFilterOptions = z
  .object({ materials: z.array(FilterOption), locations: z.array(FilterOption) })
  .openapi("AuctionRaStageInviteFilterOptions");

export const AuctionRaStageInvitedBidder = z
  .object({
    bidderId: z.number().int(),
    companyName: z.string(),
    invitedBy: z.string(),
    invitedAt: z.string(),
    entryStages: z
      .array(z.string())
      .openapi({ description: "RFI/RFP/RFQ labels only — a stage invitation never carries the auction itself as an entry point." }),
  })
  .openapi("AuctionRaStageInvitedBidder");

export const AuctionRaStageInvitedBidderList = z
  .array(AuctionRaStageInvitedBidder)
  .openapi("AuctionRaStageInvitedBidderList");

export const ActiveRaAuction = z
  .object({
    auctionId: z.number().int(),
    auctionNumber: z.string().nullable(),
    clientName: z.string().nullable(),
    enabledStages: z.array(z.enum(["rfi", "rfp", "rfq"])),
  })
  .openapi("ActiveRaAuction");

export const ActiveRaAuctionList = z.array(ActiveRaAuction).openapi("ActiveRaAuctionList");

export const AuctionRaStageCarryForwardResult = z
  .object({
    sourceStageKey: z
      .enum(["rfi", "rfp", "rfq"])
      .openapi({ description: "The enabled stage the shortlisted bidders were taken from." }),
    promoted: z
      .number()
      .int()
      .openapi({ description: "Bidders carried into the stage by this call." }),
    skipped: z
      .number()
      .int()
      .openapi({ description: "Shortlisted bidders already present in the stage, left untouched." }),
  })
  .openapi("AuctionRaStageCarryForwardResult");
