import { randomUUID } from "node:crypto";
import {
  BidderRaStagesErrorMessages,
  BidderRaStagesValidationMessages,
} from "../../messages/bidder-ra-stages/messages.js";
import { formatUtcNow } from "../../shared/date.js";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import { isReopenActive } from "../../lib/auction-ra-stages/reopen-gate.js";
import { auctionRaStageResponseLogs } from "../../db/schema/auction-ra-stage-response-logs.js";
import { auctionRaStageInvitedBidders } from "../../db/schema/auction-ra-stage-invitations.js";
import { auctionRaStageQuestions, auctionRaStages } from "../../db/schema/auction-ra-stages.js";
import {
  auctionRaStageAnswers,
  auctionRaStageAnswersDraft,
  auctionRaStageResponses,
  auctionRaStageLotQuotes,
  auctionRaStageLotQuotesDraft,
  type AuctionRaStageAnswerFileRef,
  type AuctionRaStageResponseStatus,
} from "../../db/schema/auction-ra-stage-responses.js";
import { AUCTION_RA_STAGE_KEYS, type AuctionRaStageKey } from "../../db/schema/question-templates.js";
import { auctions } from "../../db/schema/auctions.js";
import { clients } from "../../db/schema/clients.js";
import { auctionLots, auctionLotItems } from "../../db/schema/auction-lots.js";
import { uoms } from "../../db/schema/uoms.js";
import { copyObject, deleteObject, getSignedDownloadUrl } from "../../lib/r2.js";
import {
  DEFAULT_MAX_FILE_SIZE_MB,
  extensionsForFileUploadTypes,
  fileUploadTypeLabels,
  raStageAnswerFolder,
  raStageDraftAnswerFolder,
  raStageFileExtension,
  sanitizeRaStageFileName,
  type RaStageFileScope,
} from "../../lib/auction-ra-stages/r2-keys.js";
import {
  existingFileRefsByQuestionId,
  keysUnderPrefix,
  mergeFileRefs,
  supersededKeys,
  type FileRefsByQuestionId,
} from "../../lib/auction-ra-stages/file-refs.js";
import { fileUploadService, FileValidationError } from "../file-upload.service.js";
import { fileTypeLimitsMasterService } from "../masters/file-type-limits.service.js";
import type { FileTypeLimitsMb } from "../../lib/file-type-limits/constants.js";
import {
  fileTypeForExtension,
  limitsForQuestion,
  resolveMaxFileSizeMb,
} from "../../lib/file-type-limits/resolve.js";
import {
  previousEnabledStageKey,
  questionRowToDto,
  type AuctionRaStageQuestionDto,
} from "./dto.js";
import { AuctionRaStageValidationError } from "./errors.js";

export type BidderStageListItemDto = {
  stageKey: AuctionRaStageKey;
  stageStatus: "draft" | "published" | "closed";
  startsAt: string | null;
  endsAt: string | null;
  questionCount: number;
  requiredQuestionCount: number;
  responseStatus: "invited" | "draft" | "submitted" | null;
  isShortlisted: boolean | null;
  rejectionReason: string | null;
  /** Non-null while the admin has reopened this response for the bidder. */
  reopen: BidderReopenDto | null;
};

/** An active admin reopen: the bidder may edit and resubmit until `reopenUntil`. */
export type BidderReopenDto = {
  reopenedAt: string;
  reopenUntil: string;
  reason: string | null;
  /** When the submission that stands if the bidder does nothing was made. */
  submittedAt: string | null;
};

export type RfqLotDto = {
  lotId: number;
  lotNumber: string | null;
  materialName: string | null;
  quantity: string | null;
  uom: string | null;
  maxPrice: string | null;
  quotedAmount: string | null;
};

export type BidderStageDetailDto = {
  stageKey: AuctionRaStageKey;
  stageStatus: "draft" | "published" | "closed";
  auctionNumber: string | null;
  clientId: number;
  clientName: string | null;
  startsAt: string | null;
  endsAt: string | null;
  responseStatus: "invited" | "draft" | "submitted";
  isShortlisted: boolean | null;
  rejectionReason: string | null;
  questions: AuctionRaStageQuestionDto[];
  answers: Record<string, StageAnswerValue>;
  lots: RfqLotDto[];
  reopen: BidderReopenDto | null;
};

/** A stored file behind a `file_upload` answer, as the bidder UI renders it. */
export type RaStageFileAnswerDto = {
  /** The bidder's own filename — never the UUID storage name. */
  fileName: string;
  /** Presigned GET URL, valid for one hour. */
  url: string;
};

export type StageAnswerValue = string | string[] | RaStageFileAnswerDto[] | null;

export type SubmitAnswerValue = string | string[] | undefined;


/** The nearest enabled stage before `stageKey` for this auction, or null. */
async function previousEnabledStageKeyForAuction(
  auctionId: number,
  stageKey: AuctionRaStageKey,
): Promise<AuctionRaStageKey | null> {
  const rows = await db
    .select({ stageKey: auctionRaStages.stageKey, enabled: auctionRaStages.enabled })
    .from(auctionRaStages)
    .where(eq(auctionRaStages.auctionId, auctionId));
  return previousEnabledStageKey(rows, stageKey);
}

async function requireResponseRow(
  auctionId: number,
  stageKey: AuctionRaStageKey,
  bidderId: number,
) {
  const [row] = await db
    .select({
      responseId: auctionRaStageResponses.id,
      responseStatus: auctionRaStageResponses.status,
      isShortlisted: auctionRaStageResponses.isShortlisted,
      rejectionReason: auctionRaStageResponses.rejectionReason,
      submittedAt: auctionRaStageResponses.submittedAt,
      reopenedAt: auctionRaStageResponses.reopenedAt,
      reopenUntil: auctionRaStageResponses.reopenUntil,
      reopenReason: auctionRaStageResponses.reopenReason,
      auctionStatus: auctions.status,
      stageId: auctionRaStages.id,
      stageEnabled: auctionRaStages.enabled,
      stageStatus: auctionRaStages.status,
      startsAt: auctionRaStages.startsAt,
      endsAt: auctionRaStages.endsAt,
      auctionNumber: auctions.auctionNumber,
      clientId: clients.id,
      clientName: clients.companyName,
    })
    .from(auctionRaStageResponses)
    .innerJoin(auctionRaStages, eq(auctionRaStages.id, auctionRaStageResponses.auctionRaStageId))
    .innerJoin(auctions, eq(auctions.id, auctionRaStages.auctionId))
    .innerJoin(clients, eq(clients.id, auctions.clientId))
    .where(
      and(
        eq(auctionRaStages.auctionId, auctionId),
        eq(auctionRaStages.stageKey, stageKey),
        eq(auctionRaStageResponses.bidderId, bidderId),
      ),
    )
    .limit(1);

  if (row) return row;

  // No response row yet — check if the bidder is actively invited to this auction.
  // A response row may be missing for bidders invited before the row-creation
  // logic was added; create it on first access.
  const [invitation] = await db
    .select({ entryStage: auctionRaStageInvitedBidders.entryStage })
    .from(auctionRaStageInvitedBidders)
    .where(
      and(
        eq(auctionRaStageInvitedBidders.auctionId, auctionId),
        eq(auctionRaStageInvitedBidders.bidderId, bidderId),
        eq(auctionRaStageInvitedBidders.isActive, true),
      ),
    )
    .limit(1);

  if (!invitation) {
    throw new AuctionRaStageValidationError(BidderRaStagesErrorMessages.NOT_INVITED);
  }

  // Reject access to stages before the bidder's entry point.
  const entryIndex = invitation.entryStage ? AUCTION_RA_STAGE_KEYS.indexOf(invitation.entryStage) : 0;
  const stageIndex = AUCTION_RA_STAGE_KEYS.indexOf(stageKey);
  if (stageIndex < entryIndex) {
    throw new AuctionRaStageValidationError(BidderRaStagesErrorMessages.NOT_INVITED);
  }

  // Past the entry stage, membership is granted by the admin carrying the
  // bidder forward (which creates the row up front) — never by the bidder
  // simply asking for the stage. Without this, a bidder rejected at RFI could
  // materialise their own RFP row just by opening it.
  if (stageIndex > entryIndex) {
    const previousKey = await previousEnabledStageKeyForAuction(auctionId, stageKey);
    if (!previousKey) {
      throw new AuctionRaStageValidationError(BidderRaStagesErrorMessages.NOT_INVITED);
    }
    const [previous] = await db
      .select({ isShortlisted: auctionRaStageResponses.isShortlisted })
      .from(auctionRaStageResponses)
      .innerJoin(
        auctionRaStages,
        eq(auctionRaStages.id, auctionRaStageResponses.auctionRaStageId),
      )
      .where(
        and(
          eq(auctionRaStages.auctionId, auctionId),
          eq(auctionRaStages.stageKey, previousKey),
          eq(auctionRaStageResponses.bidderId, bidderId),
        ),
      )
      .limit(1);
    if (previous?.isShortlisted !== true) {
      throw new AuctionRaStageValidationError(BidderRaStagesErrorMessages.NOT_INVITED);
    }
  }

  const [stageRow] = await db
    .select({
      stageId: auctionRaStages.id,
      stageEnabled: auctionRaStages.enabled,
      stageStatus: auctionRaStages.status,
      startsAt: auctionRaStages.startsAt,
      endsAt: auctionRaStages.endsAt,
      auctionStatus: auctions.status,
      auctionNumber: auctions.auctionNumber,
      clientId: clients.id,
      clientName: clients.companyName,
    })
    .from(auctionRaStages)
    .innerJoin(auctions, eq(auctions.id, auctionRaStages.auctionId))
    .innerJoin(clients, eq(clients.id, auctions.clientId))
    .where(
      and(
        eq(auctionRaStages.auctionId, auctionId),
        eq(auctionRaStages.stageKey, stageKey),
        // A stage the admin skipped is not a stage the bidder can walk into.
        eq(auctionRaStages.enabled, true),
      ),
    )
    .limit(1);

  if (!stageRow) {
    throw new AuctionRaStageValidationError(BidderRaStagesErrorMessages.NOT_INVITED);
  }

  const now = formatUtcNow();
  const [created] = await db
    .insert(auctionRaStageResponses)
    .values({ auctionRaStageId: stageRow.stageId, bidderId, status: "invited", createdAt: now })
    .onConflictDoNothing()
    .returning({
      responseId: auctionRaStageResponses.id,
      responseStatus: auctionRaStageResponses.status,
      isShortlisted: auctionRaStageResponses.isShortlisted,
      rejectionReason: auctionRaStageResponses.rejectionReason,
    });

  if (!created) {
    throw new AuctionRaStageValidationError(BidderRaStagesErrorMessages.NOT_INVITED);
  }

  return {
    ...created,
    ...stageRow,
    submittedAt: null as string | null,
    reopenedAt: null as string | null,
    reopenUntil: null as string | null,
    reopenReason: null as string | null,
  };
}

export type RaStageWindowDto = {
  auctionId: number;
  auctionNumber: string | null;
  clientName: string | null;
  stageKey: AuctionRaStageKey;
  stageStatus: "draft" | "published" | "closed";
  startsAt: string | null;
  endsAt: string | null;
  responseStatus: "invited" | "draft" | "submitted";
  isShortlisted: boolean | null;
  /** Deadline of an active admin reopen, otherwise null. */
  reopenUntil: string | null;
};

export async function listMyStageWindows(bidderId: number): Promise<RaStageWindowDto[]> {
  const rows = await db
    .select({
      auctionId: auctions.id,
      auctionNumber: auctions.auctionNumber,
      clientName: clients.companyName,
      stageKey: auctionRaStages.stageKey,
      stageStatus: auctionRaStages.status,
      startsAt: auctionRaStages.startsAt,
      endsAt: auctionRaStages.endsAt,
      responseStatus: auctionRaStageResponses.status,
      isShortlisted: auctionRaStageResponses.isShortlisted,
      reopenedAt: auctionRaStageResponses.reopenedAt,
      reopenUntil: auctionRaStageResponses.reopenUntil,
    })
    .from(auctionRaStageResponses)
    .innerJoin(auctionRaStages, eq(auctionRaStages.id, auctionRaStageResponses.auctionRaStageId))
    .innerJoin(auctions, and(eq(auctions.id, auctionRaStages.auctionId), eq(auctions.isActive, true)))
    .leftJoin(clients, eq(clients.id, auctions.clientId))
    .where(
      and(
        eq(auctionRaStageResponses.bidderId, bidderId),
        eq(auctions.status, "published"),
        // Skipped stages are not part of the flow, so they are not the
        // bidder's business — `listMyInvitations` already filters this way.
        eq(auctionRaStages.enabled, true),
      ),
    );

  return rows
    .sort(
      (a, b) =>
        AUCTION_RA_STAGE_KEYS.indexOf(a.stageKey) - AUCTION_RA_STAGE_KEYS.indexOf(b.stageKey),
    )
    .map((r) => ({
      auctionId: r.auctionId,
      auctionNumber: r.auctionNumber ?? null,
      clientName: r.clientName ?? null,
      stageKey: r.stageKey,
      stageStatus: r.stageStatus,
      startsAt: r.startsAt ?? null,
      endsAt: r.endsAt ?? null,
      responseStatus: r.responseStatus,
      isShortlisted: r.isShortlisted ?? null,
      reopenUntil: isReopenActive({
        responseStatus: r.responseStatus,
        reopenedAt: r.reopenedAt,
        reopenUntil: r.reopenUntil,
      })
        ? r.reopenUntil
        : null,
    }));
}

async function assertLotQuotesWithinMaxPrice(
  auctionId: number,
  lotQuotes: Record<number, string>,
): Promise<void> {
  const lotIds = Object.keys(lotQuotes).map(Number).filter(Number.isInteger);
  if (lotIds.length === 0) return;
  const lotRows = await db
    .select({ id: auctionLots.id, startBidPrice: auctionLots.startBidPrice })
    .from(auctionLots)
    .where(and(inArray(auctionLots.id, lotIds), eq(auctionLots.isActive, true)));
  for (const lot of lotRows) {
    if (lot.startBidPrice == null) continue;
    const quote = lotQuotes[lot.id];
    if (quote != null && Number(quote) > Number(lot.startBidPrice)) {
      throw new AuctionRaStageValidationError(
        BidderRaStagesValidationMessages.LOT_QUOTE_EXCEEDS_MAX_PRICE,
      );
    }
  }
}

/** A file as it arrives on the multipart request. */
export type IncomingStageFile = {
  questionId: string;
  filename: string;
  mimetype: string;
  buffer: Buffer;
};

type StageQuestionRow = typeof auctionRaStageQuestions.$inferSelect;
type AnswersTable = typeof auctionRaStageAnswers | typeof auctionRaStageAnswersDraft;
type QuotesTable = typeof auctionRaStageLotQuotes | typeof auctionRaStageLotQuotesDraft;

/**
 * Draft answers live in their own tables until the bidder submits, so an
 * unsubmitted response never leaves rows in the live set.
 */
function answersTableFor(status: AuctionRaStageResponseStatus): AnswersTable {
  return status === "submitted" ? auctionRaStageAnswers : auctionRaStageAnswersDraft;
}

function quotesTableFor(status: AuctionRaStageResponseStatus): QuotesTable {
  return status === "submitted" ? auctionRaStageLotQuotes : auctionRaStageLotQuotesDraft;
}

/**
 * Limit for one file: the master limit for the category its extension belongs
 * to (among the question's allowed types), tightened by the question's own
 * override. An extension in no category falls back to the default limit.
 */
function effectiveMaxFileSizeMb(
  question: StageQuestionRow,
  extension: string,
  limits: FileTypeLimitsMb,
): number {
  const type = fileTypeForExtension(extension, question.fileUploadAllowedTypes);
  const typeLimitMb = type ? limits[type] : DEFAULT_MAX_FILE_SIZE_MB;
  return resolveMaxFileSizeMb(typeLimitMb, question.fileUploadMaxFileSizeMb);
}

/** Largest limit any allowed type gives this question; the upload service's backstop. */
function questionCeilingMb(question: StageQuestionRow, limits: FileTypeLimitsMb): number {
  return Math.max(
    ...Object.values(
      limitsForQuestion(
        question.fileUploadAllowedTypes,
        question.fileUploadMaxFileSizeMb,
        limits,
      ),
    ),
  );
}

function groupFilesByQuestionId(
  files: IncomingStageFile[],
): Map<string, IncomingStageFile[]> {
  const byQuestionId = new Map<string, IncomingStageFile[]>();
  for (const file of files) {
    const existing = byQuestionId.get(file.questionId) ?? [];
    existing.push(file);
    byQuestionId.set(file.questionId, existing);
  }
  return byQuestionId;
}

/**
 * Size and type checks run here rather than relying on the upload service so
 * the bidder gets the question's own limit and accepted types in the message.
 * The same bounds are still handed to the upload service as a backstop.
 */
function assertUploadAllowed(
  question: StageQuestionRow,
  file: IncomingStageFile,
  limits: FileTypeLimitsMb,
): void {
  if (file.buffer.length === 0) {
    throw new AuctionRaStageValidationError(BidderRaStagesValidationMessages.FILE_EMPTY);
  }
  const extension = raStageFileExtension(file.filename);
  const allowedExtensions = extensionsForFileUploadTypes(question.fileUploadAllowedTypes);
  if (allowedExtensions && !allowedExtensions.includes(extension)) {
    throw new AuctionRaStageValidationError(
      BidderRaStagesValidationMessages.FILE_TYPE_NOT_ALLOWED(
        fileUploadTypeLabels(question.fileUploadAllowedTypes),
      ),
    );
  }
  const limitMb = effectiveMaxFileSizeMb(question, extension, limits);
  if (file.buffer.length > limitMb * 1024 * 1024) {
    throw new AuctionRaStageValidationError(
      BidderRaStagesValidationMessages.FILE_TOO_LARGE(limitMb),
    );
  }
}

function toValidationError(err: unknown, ceilingMb: number): never {
  if (err instanceof FileValidationError) {
    throw new AuctionRaStageValidationError(
      err.message.includes("exceeds")
        ? BidderRaStagesValidationMessages.FILE_TOO_LARGE(ceilingMb)
        : BidderRaStagesValidationMessages.FILE_TYPE_NOT_ALLOWED_GENERIC,
    );
  }
  throw err;
}

/**
 * Uploads this request's files for every file-upload question.
 *
 * `draft` keeps the bidder's own (sanitised) filename under the stage's
 * `…/draft/` prefix, so a half-finished response stays recognisable; the live
 * prefix uses the collision-proof UUID name.
 */
async function uploadFilesForQuestions(
  questionRows: StageQuestionRow[],
  filesByQuestionId: Map<string, IncomingStageFile[]>,
  scope: RaStageFileScope,
  target: "draft" | "live",
): Promise<FileRefsByQuestionId> {
  const uploaded: FileRefsByQuestionId = new Map();
  const limits = await fileTypeLimitsMasterService.getLimitsMap();
  for (const question of questionRows) {
    if (question.answerType !== "file_upload") continue;
    const questionId = String(question.id);
    const files = filesByQuestionId.get(questionId) ?? [];
    if (files.length === 0) continue;

    for (const file of files) assertUploadAllowed(question, file, limits);
    const ceilingMb = questionCeilingMb(question, limits);

    try {
      const results = await fileUploadService.uploadMany(
        files.map((f) => ({
          buffer: f.buffer,
          originalFilename: f.filename,
          mimeType: f.mimetype,
        })),
        {
          folder:
            target === "draft"
              ? raStageDraftAnswerFolder(scope)
              : raStageAnswerFolder(scope),
          minSizeBytes: 1,
          allowedExtensions: extensionsForFileUploadTypes(question.fileUploadAllowedTypes),
          maxSizeBytes: ceilingMb * 1024 * 1024,
          ...(target === "draft"
            ? { buildFileName: (original: string) => sanitizeRaStageFileName(original) }
            : {}),
        },
      );
      uploaded.set(
        questionId,
        results.map((r) => ({
          s3Key: r.s3Key,
          fileName: r.fileName,
          originalFileName: r.originalFilename,
          sizeBytes: r.sizeBytes,
        })),
      );
    } catch (err) {
      toValidationError(err, ceilingMb);
    }
  }
  return uploaded;
}

/** Best-effort cleanup: a leftover object must never fail the bidder's save. */
async function deleteObjectsQuietly(keys: string[]): Promise<void> {
  await Promise.all(
    keys.map((key) =>
      deleteObject(key).catch((err: unknown) => {
        console.error(`Failed to delete RA stage object ${key}`, err);
      }),
    ),
  );
}

/**
 * Replaces every answer row for the response in `answersTable`, then upserts
 * the lot quotes. Shared by the draft and submit paths, which differ only in
 * which pair of tables they write to.
 */
async function persistAnswers(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  opts: {
    answersTable: AnswersTable;
    quotesTable: QuotesTable;
    responseId: number;
    questionRows: StageQuestionRow[];
    answers: Record<string, SubmitAnswerValue>;
    fileRefsByQuestionId: FileRefsByQuestionId;
    lotQuotes: Record<number, string>;
    now: string;
  },
): Promise<void> {
  const answersTable = opts.answersTable as typeof auctionRaStageAnswers;
  const quotesTable = opts.quotesTable as typeof auctionRaStageLotQuotes;

  await tx.delete(answersTable).where(eq(answersTable.responseId, opts.responseId));

  for (const question of opts.questionRows) {
    const questionId = String(question.id);

    if (question.answerType === "file_upload") {
      const fileRefs = opts.fileRefsByQuestionId.get(questionId) ?? [];
      if (fileRefs.length === 0) continue;
      await tx.insert(answersTable).values({
        responseId: opts.responseId,
        stageQuestionId: question.id,
        fileRefs,
      });
      continue;
    }

    const value = opts.answers[questionId];
    if (value === undefined) continue;
    if (question.answerType === "single_choice" || question.answerType === "multiple_choice") {
      await tx.insert(answersTable).values({
        responseId: opts.responseId,
        stageQuestionId: question.id,
        valueChoices: Array.isArray(value) ? value : [value],
      });
    } else {
      await tx.insert(answersTable).values({
        responseId: opts.responseId,
        stageQuestionId: question.id,
        valueText: Array.isArray(value) ? (value[0] ?? null) : value,
      });
    }
  }

  for (const [lotIdStr, amountStr] of Object.entries(opts.lotQuotes)) {
    const lotId = Number(lotIdStr);
    if (!Number.isInteger(lotId) || !amountStr) continue;
    await tx
      .insert(quotesTable)
      .values({ responseId: opts.responseId, lotId, amount: amountStr, createdAt: opts.now })
      .onConflictDoUpdate({
        target: [quotesTable.responseId, quotesTable.lotId],
        set: { amount: amountStr, updatedAt: opts.now },
      });
  }
}

/** Shared window guard: the bidder may only write while the stage is open. */
function assertStageWritable(row: {
  responseStatus: AuctionRaStageResponseStatus;
  stageEnabled: boolean;
  stageStatus: string;
  startsAt: string | null;
  endsAt: string | null;
  auctionStatus: string;
  reopenedAt: string | null;
  reopenUntil: string | null;
}): void {
  if (row.responseStatus === "submitted") {
    throw new AuctionRaStageValidationError(BidderRaStagesErrorMessages.ALREADY_SUBMITTED);
  }
  // An admin reopen overrides the stage window for this bidder only, until the
  // deadline the admin set. The stage must still be in play and the auction live.
  if (isReopenActive(row)) {
    if (!row.stageEnabled || row.auctionStatus !== "published") {
      throw new AuctionRaStageValidationError(BidderRaStagesErrorMessages.STAGE_NOT_OPEN);
    }
    return;
  }
  // A skipped stage keeps the status it held when it was skipped — the
  // lifecycle tick only touches enabled rows — so `enabled` has to be asked
  // first or a disabled stage stays writable for as long as its window lasts.
  if (!row.stageEnabled) {
    throw new AuctionRaStageValidationError(BidderRaStagesErrorMessages.STAGE_NOT_OPEN);
  }
  if (row.stageStatus !== "published") {
    throw new AuctionRaStageValidationError(BidderRaStagesErrorMessages.STAGE_NOT_OPEN);
  }
  const nowMs = Date.now();
  const windowOpen = row.startsAt ? new Date(row.startsAt).getTime() <= nowMs : false;
  const windowClosed = row.endsAt ? new Date(row.endsAt).getTime() <= nowMs : false;
  if (!windowOpen || windowClosed) {
    throw new AuctionRaStageValidationError(BidderRaStagesErrorMessages.STAGE_NOT_OPEN);
  }
}

function reopenDto(row: {
  responseStatus: string;
  reopenedAt: string | null;
  reopenUntil: string | null;
  reopenReason: string | null;
  submittedAt: string | null;
}): BidderReopenDto | null {
  if (!isReopenActive(row) || !row.reopenedAt || !row.reopenUntil) return null;
  return {
    reopenedAt: row.reopenedAt,
    reopenUntil: row.reopenUntil,
    reason: row.reopenReason ?? null,
    submittedAt: row.submittedAt ?? null,
  };
}

export const bidderRaStageSubmissionService = {
  async listMyInvitations(
    auctionId: number,
    bidderId: number,
  ): Promise<BidderStageListItemDto[]> {
    const [invitation] = await db
      .select({ entryStage: auctionRaStageInvitedBidders.entryStage })
      .from(auctionRaStageInvitedBidders)
      .where(
        and(
          eq(auctionRaStageInvitedBidders.auctionId, auctionId),
          eq(auctionRaStageInvitedBidders.bidderId, bidderId),
          eq(auctionRaStageInvitedBidders.isActive, true),
        ),
      )
      .limit(1);

    if (!invitation) return [];

    const stages = await db
      .select({
        id: auctionRaStages.id,
        stageKey: auctionRaStages.stageKey,
        status: auctionRaStages.status,
        startsAt: auctionRaStages.startsAt,
        endsAt: auctionRaStages.endsAt,
      })
      .from(auctionRaStages)
      .where(
        and(
          eq(auctionRaStages.auctionId, auctionId),
          eq(auctionRaStages.enabled, true),
        ),
      );

    if (stages.length === 0) return [];

    const stageIds = stages.map((s) => s.id);

    const questionCounts = await db
      .select({
        auctionRaStageId: auctionRaStageQuestions.auctionRaStageId,
        count: sql<number>`count(*)::int`,
        requiredCount: sql<number>`count(*) filter (where ${auctionRaStageQuestions.required})::int`,
      })
      .from(auctionRaStageQuestions)
      .where(inArray(auctionRaStageQuestions.auctionRaStageId, stageIds))
      .groupBy(auctionRaStageQuestions.auctionRaStageId);

    const countByStageId = new Map(questionCounts.map((q) => [q.auctionRaStageId, q]));

    const responses = await db
      .select({
        stageKey: auctionRaStages.stageKey,
        status: auctionRaStageResponses.status,
        isShortlisted: auctionRaStageResponses.isShortlisted,
        rejectionReason: auctionRaStageResponses.rejectionReason,
        submittedAt: auctionRaStageResponses.submittedAt,
        reopenedAt: auctionRaStageResponses.reopenedAt,
        reopenUntil: auctionRaStageResponses.reopenUntil,
        reopenReason: auctionRaStageResponses.reopenReason,
      })
      .from(auctionRaStageResponses)
      .innerJoin(auctionRaStages, eq(auctionRaStages.id, auctionRaStageResponses.auctionRaStageId))
      .where(
        and(
          eq(auctionRaStages.auctionId, auctionId),
          eq(auctionRaStageResponses.bidderId, bidderId),
        ),
      );

    const responseByStageKey = new Map(responses.map((r) => [r.stageKey, r]));

    const orderedStages = [...stages].sort(
      (a, b) =>
        AUCTION_RA_STAGE_KEYS.indexOf(a.stageKey) - AUCTION_RA_STAGE_KEYS.indexOf(b.stageKey),
    );

    return orderedStages.map((s) => {
      const counts = countByStageId.get(s.id);
      const response = responseByStageKey.get(s.stageKey);
      return {
        stageKey: s.stageKey,
        stageStatus: s.status,
        startsAt: s.startsAt ?? null,
        endsAt: s.endsAt ?? null,
        questionCount: counts?.count ?? 0,
        requiredQuestionCount: counts?.requiredCount ?? 0,
        responseStatus: response?.status ?? null,
        isShortlisted: response?.isShortlisted ?? null,
        rejectionReason: response?.rejectionReason ?? null,
        reopen: response
          ? reopenDto({ responseStatus: response.status, ...response })
          : null,
      };
    });
  },

  async getMyStage(
    auctionId: number,
    stageKey: AuctionRaStageKey,
    bidderId: number,
  ): Promise<BidderStageDetailDto> {
    const row = await requireResponseRow(auctionId, stageKey, bidderId);

    const questionRows = await db
      .select()
      .from(auctionRaStageQuestions)
      .where(eq(auctionRaStageQuestions.auctionRaStageId, row.stageId));
    const questionById = new Map(questionRows.map((q) => [q.id, q]));

    // An unsubmitted response's answers live in the draft tables.
    const answersTable = answersTableFor(row.responseStatus) as typeof auctionRaStageAnswers;
    const quotesTable = quotesTableFor(row.responseStatus) as typeof auctionRaStageLotQuotes;

    const answerRows = await db
      .select()
      .from(answersTable)
      .where(eq(answersTable.responseId, row.responseId));

    // Sign every stored object once so file answers come back as usable links.
    const allS3Keys = answerRows.flatMap((a) => (a.fileRefs ?? []).map((f) => f.s3Key));
    const signedUrls = await Promise.all(allS3Keys.map((key) => getSignedDownloadUrl(key)));
    const urlByS3Key = new Map(allS3Keys.map((key, i) => [key, signedUrls[i]!]));

    const answers: Record<string, StageAnswerValue> = {};
    for (const a of answerRows) {
      const question = questionById.get(a.stageQuestionId);
      if (question?.answerType === "file_upload") {
        answers[String(a.stageQuestionId)] = (a.fileRefs ?? []).map((f) => ({
          fileName: f.originalFileName ?? f.fileName,
          url: urlByS3Key.get(f.s3Key) ?? "",
        }));
        continue;
      }
      answers[String(a.stageQuestionId)] = a.valueChoices ?? a.valueText ?? null;
    }

    // Fetch auction lots + existing lot quotes (relevant for RFQ stage).
    const lotRows = await db
      .select({
        id: auctionLots.id,
        lotNumber: auctionLots.lotNumber,
        quantity: auctionLots.quantity,
        uomCode: uoms.code,
        startBidPrice: auctionLots.startBidPrice,
        displayOrder: auctionLots.displayOrder,
      })
      .from(auctionLots)
      .leftJoin(uoms, eq(uoms.id, auctionLots.uomId))
      .where(and(eq(auctionLots.auctionId, auctionId), eq(auctionLots.isActive, true)))
      .orderBy(auctionLots.displayOrder);

    const lotIds = lotRows.map((l) => l.id);

    const [firstItemRows, quoteRows] = await Promise.all([
      lotIds.length
        ? db
            .select({ lotId: auctionLotItems.lotId, materialName: auctionLotItems.materialName })
            .from(auctionLotItems)
            .where(and(inArray(auctionLotItems.lotId, lotIds), eq(auctionLotItems.isActive, true)))
        : [],
      lotIds.length
        ? db
            .select({ lotId: quotesTable.lotId, amount: quotesTable.amount })
            .from(quotesTable)
            .where(eq(quotesTable.responseId, row.responseId))
        : [],
    ]);

    const materialByLotId = new Map<number, string | null>();
    for (const item of firstItemRows) {
      if (!materialByLotId.has(item.lotId)) materialByLotId.set(item.lotId, item.materialName ?? null);
    }
    const quoteByLotId = new Map(quoteRows.map((q) => [q.lotId, q.amount ?? null]));

    const lots: RfqLotDto[] = lotRows.map((l) => ({
      lotId: l.id,
      lotNumber: l.lotNumber ?? null,
      materialName: materialByLotId.get(l.id) ?? null,
      quantity: l.quantity ?? null,
      uom: l.uomCode ?? null,
      maxPrice: l.startBidPrice ?? null,
      quotedAmount: quoteByLotId.get(l.id) ?? null,
    }));

    const limits = await fileTypeLimitsMasterService.getLimitsMap();

    return {
      stageKey,
      stageStatus: row.stageStatus,
      auctionNumber: row.auctionNumber ?? null,
      clientId: row.clientId,
      clientName: row.clientName ?? null,
      startsAt: row.startsAt ?? null,
      endsAt: row.endsAt ?? null,
      responseStatus: row.responseStatus,
      isShortlisted: row.isShortlisted ?? null,
      rejectionReason: row.rejectionReason ?? null,
      questions: questionRows.map((q) => questionRowToDto(q, limits)),
      answers,
      lots,
      reopen: reopenDto(row),
    };
  },

  async saveDraft(
    auctionId: number,
    stageKey: AuctionRaStageKey,
    bidderId: number,
    answers: Record<string, SubmitAnswerValue>,
    files: IncomingStageFile[],
    _userId: number,
    lotQuotes: Record<number, string> = {},
  ): Promise<void> {
    const row = await requireResponseRow(auctionId, stageKey, bidderId);
    assertStageWritable(row);

    const questionRows = await db
      .select()
      .from(auctionRaStageQuestions)
      .where(eq(auctionRaStageQuestions.auctionRaStageId, row.stageId));

    if (stageKey === "rfq" && Object.keys(lotQuotes).length > 0) {
      await assertLotQuotesWithinMaxPrice(auctionId, lotQuotes);
    }

    const scope: RaStageFileScope = { auctionId, stageKey, bidderId };

    const existingRows = await db
      .select({
        stageQuestionId: auctionRaStageAnswersDraft.stageQuestionId,
        fileRefs: auctionRaStageAnswersDraft.fileRefs,
      })
      .from(auctionRaStageAnswersDraft)
      .where(eq(auctionRaStageAnswersDraft.responseId, row.responseId));
    const existingFileRefs = existingFileRefsByQuestionId(existingRows);

    // R2 writes stay outside the transaction, as elsewhere in this service.
    const freshFileRefs = await uploadFilesForQuestions(
      questionRows,
      groupFilesByQuestionId(files),
      scope,
      "draft",
    );

    const now = formatUtcNow();
    await db.transaction(async (tx) => {
      await persistAnswers(tx, {
        answersTable: auctionRaStageAnswersDraft,
        quotesTable: auctionRaStageLotQuotesDraft,
        responseId: row.responseId,
        questionRows,
        answers,
        fileRefsByQuestionId: mergeFileRefs(existingFileRefs, freshFileRefs),
        lotQuotes,
        now,
      });

      await tx
        .update(auctionRaStageResponses)
        .set({ status: "draft", updatedAt: now })
        .where(eq(auctionRaStageResponses.id, row.responseId));
    });

    // Only once the new refs are committed is the old object safe to drop.
    // While a reopen is active, the draft's refs may still point at the objects
    // of the last submission, which must survive as the fallback. Only drop
    // objects that live under the draft prefix.
    const draftPrefix = `${raStageDraftAnswerFolder(scope)}/`;
    const superseded = supersededKeys(existingFileRefs, freshFileRefs);
    await deleteObjectsQuietly(
      row.reopenedAt ? keysUnderPrefix(superseded, draftPrefix) : superseded,
    );
  },

  async submit(
    auctionId: number,
    stageKey: AuctionRaStageKey,
    bidderId: number,
    answers: Record<string, SubmitAnswerValue>,
    files: IncomingStageFile[],
    _userId: number,
    lotQuotes: Record<number, string> = {},
  ): Promise<void> {
    const row = await requireResponseRow(auctionId, stageKey, bidderId);
    assertStageWritable(row);

    const questionRows = await db
      .select()
      .from(auctionRaStageQuestions)
      .where(eq(auctionRaStageQuestions.auctionRaStageId, row.stageId));

    const scope: RaStageFileScope = { auctionId, stageKey, bidderId };

    const draftRows = await db
      .select()
      .from(auctionRaStageAnswersDraft)
      .where(eq(auctionRaStageAnswersDraft.responseId, row.responseId));
    const draftFileRefs = existingFileRefsByQuestionId(draftRows);

    // A resubmit replaces the live rows, so the previous submission's objects
    // that nothing points at afterwards are dropped once the commit succeeds.
    const wasReopened = isReopenActive(row);
    const previousLiveKeys = wasReopened
      ? (
          await db
            .select({ fileRefs: auctionRaStageAnswers.fileRefs })
            .from(auctionRaStageAnswers)
            .where(eq(auctionRaStageAnswers.responseId, row.responseId))
        ).flatMap((a) => (a.fileRefs ?? []).map((f) => f.s3Key))
      : [];

    // Files attached to this request go straight to the live prefix.
    const freshFileRefs = await uploadFilesForQuestions(
      questionRows,
      groupFilesByQuestionId(files),
      scope,
      "live",
    );
    const mergedFileRefs = mergeFileRefs(draftFileRefs, freshFileRefs);

    // Text answers not re-sent with the submit fall back to the draft.
    const draftAnswers: Record<string, SubmitAnswerValue> = {};
    for (const draftRow of draftRows) {
      const value = draftRow.valueChoices ?? draftRow.valueText ?? undefined;
      if (value != null) draftAnswers[String(draftRow.stageQuestionId)] = value;
    }
    const mergedAnswers: Record<string, SubmitAnswerValue> = { ...draftAnswers, ...answers };

    // Validate against the merged set, so a file uploaded while drafting still
    // satisfies a required question without the bidder re-picking it.
    for (const question of questionRows) {
      if (!question.required) continue;
      const questionId = String(question.id);
      if (question.answerType === "file_upload") {
        if ((mergedFileRefs.get(questionId) ?? []).length === 0) {
          throw new AuctionRaStageValidationError(
            BidderRaStagesValidationMessages.ALL_REQUIRED_QUESTIONS_MUST_BE_ANSWERED,
          );
        }
        continue;
      }
      const value = mergedAnswers[questionId];
      const hasValue = Array.isArray(value) ? value.length > 0 : !!value && value.length > 0;
      if (!hasValue) {
        throw new AuctionRaStageValidationError(
          BidderRaStagesValidationMessages.ALL_REQUIRED_QUESTIONS_MUST_BE_ANSWERED,
        );
      }
    }

    const draftQuoteRows = await db
      .select({ lotId: auctionRaStageLotQuotesDraft.lotId, amount: auctionRaStageLotQuotesDraft.amount })
      .from(auctionRaStageLotQuotesDraft)
      .where(eq(auctionRaStageLotQuotesDraft.responseId, row.responseId));
    const mergedLotQuotes: Record<number, string> = {};
    for (const quote of draftQuoteRows) {
      if (quote.amount != null) mergedLotQuotes[quote.lotId] = quote.amount;
    }
    Object.assign(mergedLotQuotes, lotQuotes);

    if (stageKey === "rfq" && Object.keys(mergedLotQuotes).length > 0) {
      await assertLotQuotesWithinMaxPrice(auctionId, mergedLotQuotes);
    }

    // Promote draft objects by COPYING first. `renameObject` would delete the
    // source immediately, so a failure below would leave the draft rows
    // pointing at keys that no longer exist.
    const draftPrefix = `${raStageDraftAnswerFolder(scope)}/`;
    const livePrefix = raStageAnswerFolder(scope);
    const promotedDraftKeys: string[] = [];
    const finalFileRefs: FileRefsByQuestionId = new Map();

    for (const [questionId, refs] of mergedFileRefs) {
      const promoted: AuctionRaStageAnswerFileRef[] = [];
      for (const ref of refs) {
        if (!ref.s3Key.startsWith(draftPrefix)) {
          promoted.push(ref);
          continue;
        }
        const extension = raStageFileExtension(ref.originalFileName ?? ref.fileName);
        const liveFileName = `${randomUUID()}${extension ? `.${extension}` : ""}`;
        const liveKey = `${livePrefix}/${liveFileName}`;
        await copyObject({ fromKey: ref.s3Key, toKey: liveKey });
        promotedDraftKeys.push(ref.s3Key);
        promoted.push({
          s3Key: liveKey,
          fileName: liveFileName,
          originalFileName: ref.originalFileName ?? ref.fileName,
          sizeBytes: ref.sizeBytes,
        });
      }
      finalFileRefs.set(questionId, promoted);
    }

    const now = formatUtcNow();
    await db.transaction(async (tx) => {
      await persistAnswers(tx, {
        answersTable: auctionRaStageAnswers,
        quotesTable: auctionRaStageLotQuotes,
        responseId: row.responseId,
        questionRows,
        answers: mergedAnswers,
        fileRefsByQuestionId: finalFileRefs,
        lotQuotes: mergedLotQuotes,
        now,
      });

      // Promotion is a move: nothing is left staged once it is submitted.
      await tx
        .delete(auctionRaStageAnswersDraft)
        .where(eq(auctionRaStageAnswersDraft.responseId, row.responseId));
      await tx
        .delete(auctionRaStageLotQuotesDraft)
        .where(eq(auctionRaStageLotQuotesDraft.responseId, row.responseId));

      await tx
        .update(auctionRaStageResponses)
        .set({
          status: "submitted",
          submittedAt: now,
          updatedAt: now,
          reopenedAt: null,
          reopenedBy: null,
          reopenReason: null,
          reopenUntil: null,
        })
        .where(eq(auctionRaStageResponses.id, row.responseId));

      if (wasReopened) {
        await tx.insert(auctionRaStageResponseLogs).values({
          responseId: row.responseId,
          event: "resubmitted",
          previousSubmittedAt: row.submittedAt,
          actorUserId: null,
          createdAt: now,
        });
      }
    });

    const keptKeys = new Set(
      [...finalFileRefs.values()].flatMap((refs) => refs.map((ref) => ref.s3Key)),
    );
    await deleteObjectsQuietly([
      ...promotedDraftKeys,
      ...previousLiveKeys.filter((key) => !keptKeys.has(key)),
    ]);
  },
};
