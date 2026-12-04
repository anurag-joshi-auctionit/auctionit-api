import { AuctionRaStagesValidationMessages } from "../../messages/auction-ra-stages/messages.js";
import { z } from "zod";
import { AUCTION_RA_STAGE_KEYS } from "../../db/schema/question-templates.js";
import { questionInputSchema } from "../question-templates/schemas.js";

export const saveStagesConfigSchema = z.object({
  enabledKeys: z.array(z.enum(AUCTION_RA_STAGE_KEYS)),
});
export type SaveStagesConfigInput = z.infer<typeof saveStagesConfigSchema>;

export const saveStageSetupSchema = z.object({
  questions: z.array(questionInputSchema).default([]),
  /** Accepted for request-shape compatibility with the frontend; always discarded. */
  lineItems: z.array(z.unknown()).optional(),
  startsAt: z
    .string()
    .trim()
    .min(1, AuctionRaStagesValidationMessages.STARTS_AT_REQUIRED),
  endsAt: z.string().trim().min(1, AuctionRaStagesValidationMessages.ENDS_AT_REQUIRED),
});
export type SaveStageSetupInput = z.infer<typeof saveStageSetupSchema>;

export const setStageDecisionSchema = z
  .object({
    isShortlisted: z.boolean(),
    rejectionReason: z.string().trim().max(500).nullable().optional(),
  })
  .refine(
    (d) => d.isShortlisted || (d.rejectionReason != null && d.rejectionReason.length > 0),
    {
      message: AuctionRaStagesValidationMessages.REJECTION_REASON_REQUIRED,
      path: ["rejectionReason"],
    },
  );
export type SetStageDecisionInput = z.infer<typeof setStageDecisionSchema>;

export const inviteBiddersSchema = z.object({
  bidderIds: z
    .array(z.number().int().positive())
    .min(1, AuctionRaStagesValidationMessages.SELECT_AT_LEAST_ONE_BIDDER),
  entryStage: z.enum(AUCTION_RA_STAGE_KEYS).optional(),
});
export type InviteBiddersInput = z.infer<typeof inviteBiddersSchema>;

export const invitableBiddersQuerySchema = z.object({
  material: z.string().trim().optional(),
  location: z.string().trim().optional(),
});

export const STAGE_RESPONSE_SORT_FIELDS = ["bidderName", "status", "submittedAt"] as const;
export const STAGE_RESPONSE_STATUSES = ["invited", "draft", "submitted"] as const;
export const STAGE_RESPONSE_REVIEW_STATUSES = ["shortlisted", "rejected", "under_review"] as const;

export const stageResponsesListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
  search: z.string().trim().optional(),
  responseStatus: z.enum(STAGE_RESPONSE_STATUSES).optional(),
  reviewStatus: z.enum(STAGE_RESPONSE_REVIEW_STATUSES).optional(),
  /** Defaults to submittedAt ascending — earliest submission first. */
  sortBy: z.enum(STAGE_RESPONSE_SORT_FIELDS).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
});
export type StageResponsesListParams = z.infer<typeof stageResponsesListQuerySchema>;

export const reopenResponseSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(1, AuctionRaStagesValidationMessages.REOPEN_REASON_REQUIRED)
    .max(500, AuctionRaStagesValidationMessages.REOPEN_REASON_TOO_LONG),
  reopenUntil: z
    .string({ error: AuctionRaStagesValidationMessages.REOPEN_UNTIL_REQUIRED })
    .min(1, AuctionRaStagesValidationMessages.REOPEN_UNTIL_REQUIRED)
    .refine((v) => !Number.isNaN(new Date(v).getTime()), {
      message: AuctionRaStagesValidationMessages.REOPEN_UNTIL_INVALID,
    }),
});
export type ReopenResponseInput = z.infer<typeof reopenResponseSchema>;
