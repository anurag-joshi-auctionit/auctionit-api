import { ErrorBody, OkBody } from "../common.js";
import { documentRouter } from "../define.js";
import { z } from "../zod.js";
import {
  BidderRaStageDetail,
  BidderRaStageInvitationList,
  RaStageWindowList,
} from "../responses/bidder-ra-stages.js";

// Docs for src/routes/bidder-ra-stages.ts (mounted at /auctions/me) — see docs/api/README.md.
const r = documentRouter("/auctions/me");

const AuctionIdParam = z.object({
  auctionId: z.coerce.number().int().positive().openapi({ example: 1 }),
});
const AuctionIdStageKeyParam = AuctionIdParam.extend({
  stageKey: z.enum(["rfi", "rfp", "rfq"]),
});

r.get("/ra-stages", {
  summary: "List all RA stage windows across auctions",
  description:
    "Returns every RA stage the bidder is invited to or shortlisted into, across all published auctions.",
  responses: { 200: RaStageWindowList },
});

r.get("/:auctionId/ra-stages", {
  summary: "List my RA Stage invitations for an auction",
  params: AuctionIdParam,
  responses: { 200: BidderRaStageInvitationList },
});

r.get("/:auctionId/ra-stages/:stageKey", {
  summary: "Get my stage questions and response",
  params: AuctionIdStageKeyParam,
  responses: {
    200: BidderRaStageDetail,
    400: { description: "Not invited to this stage.", schema: ErrorBody },
  },
});

r.post("/:auctionId/ra-stages/:stageKey/draft", {
  summary: "Save a draft response for a stage",
  description:
    "multipart/form-data: same shape as /submit but no required-field validation. Stores answers in the draft tables and uploaded files under the stage's …/draft/ prefix keyed by the bidder's own filename. Re-saving without re-attaching a file keeps the file already stored. Nothing is written to the submitted tables until /submit.",
  bodyContentType: "multipart/form-data",
  params: AuctionIdStageKeyParam,
  body: z.object({
    answers: z.string().openapi({ description: "JSON-encoded Record<questionId, string | string[]>." }),
    lotQuotes: z
      .string()
      .optional()
      .openapi({ description: "JSON-encoded Record<lotId, string> of RFQ lot quotes." }),
    "file_{questionId}": z
      .string()
      .optional()
      .openapi({
        type: "string",
        format: "binary",
        description:
          "One file field per file_upload question, named file_<questionId>. A question left out keeps the file already saved against it.",
      }),
  }),
  responses: {
    200: OkBody,
    400: {
      description: "Not invited, already submitted, or stage not open.",
      schema: ErrorBody,
    },
  },
});

r.post("/:auctionId/ra-stages/:stageKey/submit", {
  summary: "Submit my stage response",
  description:
    "multipart/form-data: a JSON-encoded `answers` field (Record<questionId, string | string[]>) plus one `file_<questionId>` file field per file-upload question. Anything already saved as a draft is merged in and promoted, so a file uploaded while drafting satisfies a required question without being re-attached. Draft rows and draft files are removed once the submission is stored.",
  bodyContentType: "multipart/form-data",
  params: AuctionIdStageKeyParam,
  body: z.object({
    answers: z.string().openapi({ description: "JSON-encoded Record<questionId, string | string[]>." }),
    lotQuotes: z
      .string()
      .optional()
      .openapi({ description: "JSON-encoded Record<lotId, string> of RFQ lot quotes." }),
    "file_{questionId}": z
      .string()
      .optional()
      .openapi({
        type: "string",
        format: "binary",
        description:
          "One file field per file_upload question, named file_<questionId>. A question left out keeps the file already saved against it.",
      }),
  }),
  responses: {
    200: OkBody,
    400: {
      description: "Not invited, already submitted, stage not open, or a required answer is missing.",
      schema: ErrorBody,
    },
  },
});
