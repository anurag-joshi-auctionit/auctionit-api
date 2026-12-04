import { z } from "../zod.js";

// Mirrors BidderStageInvitationDto / BidderStageDetailDto / RaStageWindowDto in
// services/auction-ra-stages/bidder-submission.service.ts.

const BidderRaStageReopen = z
  .object({
    reopenedAt: z.string(),
    reopenUntil: z.string(),
    reason: z.string().nullable(),
    submittedAt: z
      .string()
      .nullable()
      .openapi({ description: "When the submission that stands if the bidder does nothing was made." }),
  })
  .nullable()
  .openapi({
    description:
      "Present while the admin has reopened this response. The bidder may edit and resubmit until `reopenUntil`, even though the stage window has closed.",
  });

const BidderRaStageAnswerFile = z
  .object({
    fileName: z
      .string()
      .openapi({ description: "The bidder's own filename, as uploaded." }),
    url: z.string().openapi({ description: "Presigned GET URL, valid for one hour." }),
  })
  .openapi("BidderRaStageAnswerFile");

export const BidderRaStageInvitation = z
  .object({
    stageKey: z.enum(["rfi", "rfp", "rfq"]),
    status: z.enum(["invited", "draft", "submitted"]),
    isShortlisted: z.boolean().nullable(),
    rejectionReason: z.string().nullable(),
  })
  .openapi("BidderRaStageInvitation");

export const BidderRaStageInvitationList = z
  .array(BidderRaStageInvitation)
  .openapi("BidderRaStageInvitationList");

const QuestionOption = z.object({ value: z.string() });

const QuestionFileUpload = z.object({
  allowedFileTypes: z.array(z.string()),
  maxFileSizeMb: z.number().int().nullable(),
  maxFileSizeMbByType: z
    .record(z.string(), z.number().int())
    .describe("Effective limit in MB per allowed file type: the Masters limit, tightened by maxFileSizeMb."),
});

const BidderRaStageQuestion = z
  .object({
    id: z.string(),
    question: z.string(),
    answerType: z.string(),
    weight: z.number().int(),
    required: z.boolean(),
    options: z.array(QuestionOption),
    fileUpload: QuestionFileUpload,
  })
  .openapi("BidderRaStageQuestion");

export const RaStageWindow = z
  .object({
    auctionId: z.number().int().positive(),
    auctionNumber: z.string().nullable(),
    clientName: z.string().nullable(),
    stageKey: z.enum(["rfi", "rfp", "rfq"]),
    stageStatus: z.enum(["draft", "published", "closed"]),
    startsAt: z.string().nullable(),
    endsAt: z.string().nullable(),
    responseStatus: z.enum(["invited", "draft", "submitted"]),
    isShortlisted: z.boolean().nullable(),
    reopenUntil: z
      .string()
      .nullable()
      .openapi({ description: "Deadline of an active admin reopen; null otherwise." }),
  })
  .openapi("RaStageWindow");

export const RaStageWindowList = z.array(RaStageWindow).openapi("RaStageWindowList");

export const BidderRaStageDetail = z
  .object({
    stageKey: z.enum(["rfi", "rfp", "rfq"]),
    stageStatus: z.enum(["draft", "published", "closed"]),
    auctionNumber: z.string().nullable(),
    clientId: z.number().int(),
    clientName: z.string().nullable(),
    startsAt: z.string().nullable(),
    endsAt: z.string().nullable(),
    responseStatus: z.enum(["invited", "draft", "submitted"]),
    isShortlisted: z.boolean().nullable(),
    rejectionReason: z.string().nullable(),
    reopen: BidderRaStageReopen,
    questions: z.array(BidderRaStageQuestion),
    answers: z
      .record(
        z.string(),
        z.union([
          z.string(),
          z.array(z.string()),
          z.array(BidderRaStageAnswerFile),
          z.null(),
        ]),
      )
      .openapi({
        description:
          "Question id -> the stored answer, for resuming a draft or reviewing a submission. file_upload questions return an array of stored files.",
      }),
  })
  .openapi("BidderRaStageDetail");
