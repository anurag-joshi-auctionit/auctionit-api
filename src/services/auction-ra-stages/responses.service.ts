import { formatUtcNow } from "../../shared/date.js";
import { and, asc, desc, eq, ilike, inArray, isNull, sql, count } from "drizzle-orm";
import { db } from "../../db/index.js";
import { auctionRaStageQuestions, auctionRaStages } from "../../db/schema/auction-ra-stages.js";
import {
  auctionRaStageAnswers,
  auctionRaStageAnswersDraft,
  auctionRaStageResponses,
  auctionRaStageLotQuotes,
  auctionRaStageLotQuotesDraft,
  type AuctionRaStageResponseStatus,
} from "../../db/schema/auction-ra-stage-responses.js";
import { auctionLots, auctionLotItems } from "../../db/schema/auction-lots.js";
import { uoms } from "../../db/schema/uoms.js";
import { bidders } from "../../db/schema/bidders.js";
import type { AuctionRaStageKey } from "../../db/schema/question-templates.js";
import { isReopenActive } from "../../lib/auction-ra-stages/reopen-gate.js";
import { enteredBefore } from "../../lib/auction-ra-stages/carry-forward.js";
import { auctionRaStageResponseLogs } from "../../db/schema/auction-ra-stage-response-logs.js";
import { users } from "../../db/schema/users.js";
import { auctionRaStageInvitedBidders } from "../../db/schema/auction-ra-stage-invitations.js";
import { getSignedDownloadUrl } from "../../lib/r2.js";
import type {
  SetStageDecisionInput,
  StageResponsesListParams,
} from "../../lib/auction-ra-stages/schemas.js";
import { clampPagination, combineConditions } from "../list-query.js";
import { requireReverseAuction, requireEditableReverseAuction, requirePublishedReverseAuction } from "./auction-context.js";
import { ensureStagesExist, nextEnabledStageKey } from "./dto.js";
import { AuctionRaStageNotFoundError } from "./errors.js";

export type StageResponseRowDto = {
  bidderId: number;
  bidderName: string;
  status: "invited" | "draft" | "submitted";
  submittedAt: string | null;
  answered: number;
  requiredAnswered: number;
  isShortlisted: boolean | null;
  rejectionReason: string | null;
  /** Non-null while a reopen is in force (response is a draft the bidder may edit). */
  reopenUntil: string | null;
  reopenCount: number;
};

export type StageResponsesPageDto = {
  items: StageResponseRowDto[];
  /** Rows matching the search/filters — what pagination runs over. */
  total: number;
  page: number;
  pageSize: number;
  /** Whole-stage tallies, independent of search/filters, for the stage cards. */
  summary: { invited: number; submitted: number; shortlisted: number };
};

export type StageAnswerFileDto = {
  /** The bidder's own filename — never the UUID storage name. */
  fileName: string;
  /** Storage name, kept for traceability back to the R2 object. */
  storageFileName: string;
  url: string;
};

export type StageAnswerValueDto = string | string[] | StageAnswerFileDto[] | null;

export type StageAnswerDto = { questionId: string; value: StageAnswerValueDto };

export type RfqLotQuoteDto = {
  lotId: number;
  lotNumber: string | null;
  materialName: string | null;
  quantity: string | null;
  uom: string | null;
  quotedAmount: string | null;
};

export type StageResponseReopenLogDto = {
  event: "reopened" | "reopen_cancelled" | "reopen_expired" | "resubmitted";
  reason: string | null;
  reopenUntil: string | null;
  previousSubmittedAt: string | null;
  /** Admin's name for admin-caused events; null when the bidder or system did it. */
  actorName: string | null;
  createdAt: string;
};

export type StageResponseDetailDto = StageResponseRowDto & {
  answers: StageAnswerDto[];
  lots: RfqLotQuoteDto[];
  reopenHistory: StageResponseReopenLogDto[];
};

/**
 * A draft response's answers live in the draft tables. Admins keep visibility
 * of work in progress, so reads follow the response's status rather than
 * always hitting the live tables.
 */
function answersTableFor(status: AuctionRaStageResponseStatus) {
  return (status === "submitted"
    ? auctionRaStageAnswers
    : auctionRaStageAnswersDraft) as typeof auctionRaStageAnswers;
}

function quotesTableFor(status: AuctionRaStageResponseStatus) {
  return (status === "submitted"
    ? auctionRaStageLotQuotes
    : auctionRaStageLotQuotesDraft) as typeof auctionRaStageLotQuotes;
}

async function getStageOrThrow(auctionId: number, stageKey: AuctionRaStageKey) {
  const rows = await ensureStagesExist(auctionId);
  const stage = rows.find((r) => r.stageKey === stageKey);
  if (!stage) throw new AuctionRaStageNotFoundError();
  return { stage, rows };
}

function answerValue(
  answerType: string,
  row: typeof auctionRaStageAnswers.$inferSelect,
  urlByS3Key: Map<string, string>,
): StageAnswerValueDto {
  if (answerType === "file_upload") {
    if (!row.fileRefs || row.fileRefs.length === 0) return null;
    return row.fileRefs.map((ref) => ({
      fileName: ref.originalFileName ?? ref.fileName,
      storageFileName: ref.fileName,
      url: urlByS3Key.get(ref.s3Key) ?? "",
    }));
  }
  if (answerType === "single_choice" || answerType === "multiple_choice") {
    return row.valueChoices ?? [];
  }
  return row.valueText ?? null;
}

/**
 * The next-stage response row that a reversed shortlist should take back, or
 * null when there is nothing to revoke. Two guards:
 *
 *  - only an untouched (`invited`) row is removed — once the bidder has drafted
 *    or submitted, their work stays and the admin withdraws them by hand;
 *  - only a bidder whose invitation *entered* the flow before this stage is
 *    affected. A bidder invited directly at RFP who also happened to be
 *    shortlisted at RFI keeps their RFP row when the RFI decision is reversed.
 */
async function nextStageRowToRevoke(
  rows: { id: number; stageKey: AuctionRaStageKey; enabled: boolean }[],
  stageKey: AuctionRaStageKey,
  bidderId: number,
  auctionId: number,
): Promise<number | null> {
  const nextKey = nextEnabledStageKey(rows, stageKey);
  if (!nextKey) return null;
  const nextStage = rows.find((r) => r.stageKey === nextKey);
  if (!nextStage) return null;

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

  if (!enteredBefore(invitation?.entryStage ?? null, nextKey)) return null;

  const [row] = await db
    .select({ id: auctionRaStageResponses.id })
    .from(auctionRaStageResponses)
    .where(
      and(
        eq(auctionRaStageResponses.auctionRaStageId, nextStage.id),
        eq(auctionRaStageResponses.bidderId, bidderId),
        eq(auctionRaStageResponses.status, "invited"),
      ),
    )
    .limit(1);

  return row?.id ?? null;
}

export const auctionRaStagesResponsesService = {
  async listResponses(
    auctionId: number,
    stageKey: AuctionRaStageKey,
    opts: StageResponsesListParams,
  ): Promise<StageResponsesPageDto> {
    await requireReverseAuction(auctionId);
    const { stage } = await getStageOrThrow(auctionId, stageKey);

    const questionRows = await db
      .select({ id: auctionRaStageQuestions.id, required: auctionRaStageQuestions.required })
      .from(auctionRaStageQuestions)
      .where(eq(auctionRaStageQuestions.auctionRaStageId, stage.id));
    const requiredQuestionIds = new Set(questionRows.filter((q) => q.required).map((q) => q.id));

    const stageScope = eq(auctionRaStageResponses.auctionRaStageId, stage.id);
    const search = opts.search?.trim();
    const where = combineConditions([
      stageScope,
      search ? ilike(bidders.companyName, `%${search.replace(/[%_\\]/g, "\\$&")}%`) : undefined,
      opts.responseStatus ? eq(auctionRaStageResponses.status, opts.responseStatus) : undefined,
      opts.reviewStatus
        ? and(
            eq(auctionRaStageResponses.status, "submitted"),
            opts.reviewStatus === "under_review"
              ? isNull(auctionRaStageResponses.isShortlisted)
              : eq(auctionRaStageResponses.isShortlisted, opts.reviewStatus === "shortlisted"),
          )
        : undefined,
    ]);

    const { page, pageSize, offset } = clampPagination(opts.page, opts.pageSize);
    const dir = (opts.sortOrder ?? "asc") === "desc" ? desc : asc;
    const sortBy = opts.sortBy ?? "submittedAt";
    const primaryOrder =
      sortBy === "bidderName"
        ? dir(bidders.companyName)
        : sortBy === "status"
          ? dir(auctionRaStageResponses.status)
          : // Not-yet-submitted bidders have no timestamp: keep them last either way.
            sql`${auctionRaStageResponses.submittedAt} ${sql.raw(dir === desc ? "DESC" : "ASC")} NULLS LAST`;

    const [[totalRow], [summaryRow], responseRows] = await Promise.all([
      db
        .select({ total: count() })
        .from(auctionRaStageResponses)
        .innerJoin(bidders, eq(bidders.id, auctionRaStageResponses.bidderId))
        .where(where),
      db
        .select({
          invited: count(),
          submitted: sql<number>`count(*) filter (where ${auctionRaStageResponses.status} = 'submitted')`,
          shortlisted: sql<number>`count(*) filter (where ${auctionRaStageResponses.isShortlisted} = true)`,
        })
        .from(auctionRaStageResponses)
        .where(stageScope),
      db
        .select({
          id: auctionRaStageResponses.id,
          bidderId: auctionRaStageResponses.bidderId,
          bidderName: bidders.companyName,
          status: auctionRaStageResponses.status,
          submittedAt: auctionRaStageResponses.submittedAt,
          isShortlisted: auctionRaStageResponses.isShortlisted,
          rejectionReason: auctionRaStageResponses.rejectionReason,
          reopenedAt: auctionRaStageResponses.reopenedAt,
          reopenUntil: auctionRaStageResponses.reopenUntil,
          reopenCount: auctionRaStageResponses.reopenCount,
        })
        .from(auctionRaStageResponses)
        .innerJoin(bidders, eq(bidders.id, auctionRaStageResponses.bidderId))
        .where(where)
        // bidderId breaks ties so paging is stable.
        .orderBy(primaryOrder, asc(auctionRaStageResponses.bidderId))
        .limit(pageSize)
        .offset(offset),
    ]);

    const summary = {
      invited: Number(summaryRow?.invited ?? 0),
      submitted: Number(summaryRow?.submitted ?? 0),
      shortlisted: Number(summaryRow?.shortlisted ?? 0),
    };
    const total = Number(totalRow?.total ?? 0);
    if (responseRows.length === 0) return { items: [], total, page, pageSize, summary };

    // Submitted responses answer from the live tables, everything else from the
    // draft tables, so both are counted and attributed per response.
    const responseIds = responseRows.map((r) => r.id);
    const submittedIds = responseRows.filter((r) => r.status === "submitted").map((r) => r.id);
    const draftIds = responseIds.filter((id) => !submittedIds.includes(id));

    const [liveAnswerRows, draftAnswerRows] = await Promise.all([
      submittedIds.length
        ? db
            .select({
              responseId: auctionRaStageAnswers.responseId,
              stageQuestionId: auctionRaStageAnswers.stageQuestionId,
            })
            .from(auctionRaStageAnswers)
            .where(inArray(auctionRaStageAnswers.responseId, submittedIds))
        : [],
      draftIds.length
        ? db
            .select({
              responseId: auctionRaStageAnswersDraft.responseId,
              stageQuestionId: auctionRaStageAnswersDraft.stageQuestionId,
            })
            .from(auctionRaStageAnswersDraft)
            .where(inArray(auctionRaStageAnswersDraft.responseId, draftIds))
        : [],
    ]);
    const answerRows = [...liveAnswerRows, ...draftAnswerRows];

    const items = responseRows.map((row) => {
      const answers = answerRows.filter((a) => a.responseId === row.id);
      return {
        bidderId: row.bidderId,
        bidderName: row.bidderName,
        status: row.status,
        submittedAt: row.submittedAt ?? null,
        answered: answers.length,
        requiredAnswered: answers.filter((a) => requiredQuestionIds.has(a.stageQuestionId)).length,
        isShortlisted: row.isShortlisted ?? null,
        rejectionReason: row.rejectionReason ?? null,
        reopenUntil: isReopenActive({
          responseStatus: row.status,
          reopenedAt: row.reopenedAt,
          reopenUntil: row.reopenUntil,
        })
          ? row.reopenUntil
          : null,
        reopenCount: row.reopenCount,
      };
    });
    return { items, total, page, pageSize, summary };
  },

  async getResponseDetail(
    auctionId: number,
    stageKey: AuctionRaStageKey,
    bidderId: number,
  ): Promise<StageResponseDetailDto> {
    await requireReverseAuction(auctionId);
    const { stage } = await getStageOrThrow(auctionId, stageKey);

    const [response] = await db
      .select({
        id: auctionRaStageResponses.id,
        bidderId: auctionRaStageResponses.bidderId,
        bidderName: bidders.companyName,
        status: auctionRaStageResponses.status,
        submittedAt: auctionRaStageResponses.submittedAt,
        isShortlisted: auctionRaStageResponses.isShortlisted,
        rejectionReason: auctionRaStageResponses.rejectionReason,
        reopenedAt: auctionRaStageResponses.reopenedAt,
        reopenUntil: auctionRaStageResponses.reopenUntil,
        reopenCount: auctionRaStageResponses.reopenCount,
      })
      .from(auctionRaStageResponses)
      .innerJoin(bidders, eq(bidders.id, auctionRaStageResponses.bidderId))
      .where(
        and(
          eq(auctionRaStageResponses.auctionRaStageId, stage.id),
          eq(auctionRaStageResponses.bidderId, bidderId),
        ),
      )
      .limit(1);
    if (!response) throw new AuctionRaStageNotFoundError();

    const historyRows = await db
      .select({
        event: auctionRaStageResponseLogs.event,
        reason: auctionRaStageResponseLogs.reason,
        reopenUntil: auctionRaStageResponseLogs.reopenUntil,
        previousSubmittedAt: auctionRaStageResponseLogs.previousSubmittedAt,
        actorName: users.name,
        createdAt: auctionRaStageResponseLogs.createdAt,
      })
      .from(auctionRaStageResponseLogs)
      .leftJoin(users, eq(users.id, auctionRaStageResponseLogs.actorUserId))
      .where(eq(auctionRaStageResponseLogs.responseId, response.id))
      .orderBy(desc(auctionRaStageResponseLogs.createdAt), desc(auctionRaStageResponseLogs.id));

    const questionRows = await db
      .select()
      .from(auctionRaStageQuestions)
      .where(eq(auctionRaStageQuestions.auctionRaStageId, stage.id));
    const questionById = new Map(questionRows.map((q) => [q.id, q]));

    const answersTable = answersTableFor(response.status);
    const quotesTable = quotesTableFor(response.status);

    const answerRows = await db
      .select()
      .from(answersTable)
      .where(eq(answersTable.responseId, response.id));

    const allS3Keys = answerRows.flatMap((a) => (a.fileRefs ?? []).map((f) => f.s3Key));
    const signedUrls = await Promise.all(allS3Keys.map((key) => getSignedDownloadUrl(key)));
    const urlByS3Key = new Map(allS3Keys.map((key, i) => [key, signedUrls[i]!]));

    const requiredQuestionIds = new Set(
      questionRows.filter((q) => q.required).map((q) => q.id),
    );

    const lotQuoteRows = await db
      .select({
        lotId: quotesTable.lotId,
        lotNumber: auctionLots.lotNumber,
        materialName: auctionLotItems.materialName,
        quantity: auctionLots.quantity,
        uomCode: uoms.code,
        quotedAmount: quotesTable.amount,
      })
      .from(quotesTable)
      .innerJoin(auctionLots, eq(auctionLots.id, quotesTable.lotId))
      .leftJoin(
        auctionLotItems,
        eq(auctionLotItems.lotId, auctionLots.id),
      )
      .leftJoin(uoms, eq(uoms.id, auctionLots.uomId))
      .where(eq(quotesTable.responseId, response.id));

    return {
      bidderId: response.bidderId,
      bidderName: response.bidderName,
      status: response.status,
      submittedAt: response.submittedAt ?? null,
      answered: answerRows.length,
      requiredAnswered: answerRows.filter((a) => requiredQuestionIds.has(a.stageQuestionId)).length,
      isShortlisted: response.isShortlisted ?? null,
      rejectionReason: response.rejectionReason ?? null,
      reopenUntil: isReopenActive({
        responseStatus: response.status,
        reopenedAt: response.reopenedAt,
        reopenUntil: response.reopenUntil,
      })
        ? response.reopenUntil
        : null,
      reopenCount: response.reopenCount,
      reopenHistory: historyRows.map((h) => ({
        event: h.event,
        reason: h.reason ?? null,
        reopenUntil: h.reopenUntil ?? null,
        previousSubmittedAt: h.previousSubmittedAt ?? null,
        actorName: h.actorName ?? null,
        createdAt: h.createdAt,
      })),
      answers: answerRows.map((row) => {
        const question = questionById.get(row.stageQuestionId);
        return {
          questionId: String(row.stageQuestionId),
          value: answerValue(question?.answerType ?? "short_text", row, urlByS3Key),
        };
      }),
      lots: lotQuoteRows.map((r) => ({
        lotId: r.lotId,
        lotNumber: r.lotNumber ?? null,
        materialName: r.materialName ?? null,
        quantity: r.quantity ?? null,
        uom: r.uomCode ?? null,
        quotedAmount: r.quotedAmount ?? null,
      })),
    };
  },

  async setDecision(
    auctionId: number,
    stageKey: AuctionRaStageKey,
    bidderId: number,
    input: SetStageDecisionInput,
    userId: number,
  ): Promise<void> {
    await requirePublishedReverseAuction(auctionId);
    const { stage, rows } = await getStageOrThrow(auctionId, stageKey);

    const [response] = await db
      .select({ id: auctionRaStageResponses.id })
      .from(auctionRaStageResponses)
      .where(
        and(
          eq(auctionRaStageResponses.auctionRaStageId, stage.id),
          eq(auctionRaStageResponses.bidderId, bidderId),
        ),
      )
      .limit(1);
    if (!response) throw new AuctionRaStageNotFoundError();

    const now = formatUtcNow();

    // Shortlisting never promotes on its own — carrying bidders into the next
    // stage is an explicit admin action (see promotion.service.ts), because the
    // next stage is usually not even enabled yet when the decision is made.
    // Reversing a decision, however, must take back a carry-forward that has
    // not been acted on, so the two stay consistent.
    const revokeFrom = input.isShortlisted
      ? null
      : await nextStageRowToRevoke(rows, stageKey, bidderId, auctionId);

    await db.transaction(async (tx) => {
      await tx
        .update(auctionRaStageResponses)
        .set({
          isShortlisted: input.isShortlisted,
          rejectionReason: input.isShortlisted ? null : input.rejectionReason ?? null,
          decidedBy: userId,
          decidedAt: now,
          updatedAt: now,
        })
        .where(eq(auctionRaStageResponses.id, response.id));

      if (revokeFrom != null) {
        await tx
          .delete(auctionRaStageResponses)
          .where(eq(auctionRaStageResponses.id, revokeFrom));
      }
    });
  },
};
