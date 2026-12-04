import { and, eq, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  auctionRaStageResponseLogs,
  type AuctionRaStageResponseLogEvent,
} from "../../db/schema/auction-ra-stage-response-logs.js";
import {
  auctionRaStageAnswers,
  auctionRaStageAnswersDraft,
  auctionRaStageLotQuotes,
  auctionRaStageLotQuotesDraft,
  auctionRaStageResponses,
} from "../../db/schema/auction-ra-stage-responses.js";
import { auctionRaStages } from "../../db/schema/auction-ra-stages.js";
import { auctions } from "../../db/schema/auctions.js";
import { bidders } from "../../db/schema/bidders.js";
import { EMAIL_SOURCE_TYPE_AUCTION_RA_STAGE_REOPENED } from "../../db/schema/notification-email-logs.js";
import { NOTIFICATION_TYPE_AUCTION_RA_STAGE_REOPENED } from "../../db/schema/notification-types.js";
import type { AuctionRaStageKey } from "../../db/schema/question-templates.js";
import {
  buildRaStageReopenHtml,
  buildRaStageReopenSubject,
} from "../../lib/auction-ra-stages/invite-email-template.js";
import { keysUnderPrefix } from "../../lib/auction-ra-stages/file-refs.js";
import { raStageDraftAnswerFolder } from "../../lib/auction-ra-stages/r2-keys.js";
import { checkReopenGate, type ReopenGateFailure } from "../../lib/auction-ra-stages/reopen-gate.js";
import type { ReopenResponseInput } from "../../lib/auction-ra-stages/schemas.js";
import { deleteObject } from "../../lib/r2.js";
import { AuctionRaStagesErrorMessages } from "../../messages/auction-ra-stages/messages.js";
import { formatDateTime, formatUtcNow } from "../../shared/date.js";
import { enqueueEmails } from "../email-dispatch.service.js";
import { requirePublishedReverseAuction, requireReverseAuction } from "./auction-context.js";
import { ensureStagesExist, nextEnabledStageKey } from "./dto.js";
import { AuctionRaStageNotFoundError, AuctionRaStageValidationError } from "./errors.js";
import { bidderEmailsByBidderId, STAGE_LABEL } from "./stage-entry.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const GATE_MESSAGES: Record<ReopenGateFailure, string> = {
  only_submitted: AuctionRaStagesErrorMessages.REOPEN_ONLY_SUBMITTED,
  stage_not_enabled: AuctionRaStagesErrorMessages.REOPEN_STAGE_NOT_ENABLED,
  deadline_in_past: AuctionRaStagesErrorMessages.REOPEN_DEADLINE_IN_PAST,
  bidder_advanced: AuctionRaStagesErrorMessages.REOPEN_BIDDER_ADVANCED,
};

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
 * Puts a reopened response back to `submitted`: the live rows were never
 * touched, so this only discards the working copy. Returns the R2 keys that
 * belonged to the draft alone (never the submission's own objects) so the
 * caller can delete them once the transaction has committed.
 */
async function revertToSubmitted(
  tx: Tx,
  response: {
    id: number;
    submittedAt: string | null;
    reopenReason: string | null;
    reopenUntil: string | null;
  },
  scope: { auctionId: number; stageKey: AuctionRaStageKey; bidderId: number },
  event: Extract<AuctionRaStageResponseLogEvent, "reopen_cancelled" | "reopen_expired">,
  actorUserId: number | null,
  now: string,
): Promise<string[]> {
  const draftRows = await tx
    .select({ fileRefs: auctionRaStageAnswersDraft.fileRefs })
    .from(auctionRaStageAnswersDraft)
    .where(eq(auctionRaStageAnswersDraft.responseId, response.id));
  const draftPrefix = `${raStageDraftAnswerFolder(scope)}/`;
  const draftOnlyKeys = keysUnderPrefix(
    draftRows.flatMap((r) => (r.fileRefs ?? []).map((f) => f.s3Key)),
    draftPrefix,
  );

  await tx
    .delete(auctionRaStageAnswersDraft)
    .where(eq(auctionRaStageAnswersDraft.responseId, response.id));
  await tx
    .delete(auctionRaStageLotQuotesDraft)
    .where(eq(auctionRaStageLotQuotesDraft.responseId, response.id));
  await tx
    .update(auctionRaStageResponses)
    .set({
      status: "submitted",
      updatedAt: now,
      reopenedAt: null,
      reopenedBy: null,
      reopenReason: null,
      reopenUntil: null,
    })
    .where(eq(auctionRaStageResponses.id, response.id));
  await tx.insert(auctionRaStageResponseLogs).values({
    responseId: response.id,
    event,
    reason: response.reopenReason,
    reopenUntil: response.reopenUntil,
    previousSubmittedAt: response.submittedAt,
    actorUserId,
    createdAt: now,
  });
  return draftOnlyKeys;
}

export const auctionRaStagesReopenService = {
  /**
   * Lets one bidder edit and resubmit a response they have already submitted.
   * The submitted answers stay in the live tables as the fallback; the bidder
   * works on a copy in the draft tables.
   */
  async reopen(
    auctionId: number,
    stageKey: AuctionRaStageKey,
    bidderId: number,
    input: ReopenResponseInput,
    userId: number,
  ): Promise<void> {
    await requirePublishedReverseAuction(auctionId);
    const stages = await ensureStagesExist(auctionId);
    const stage = stages.find((s) => s.stageKey === stageKey);
    if (!stage) throw new AuctionRaStageNotFoundError();

    const [response] = await db
      .select({
        id: auctionRaStageResponses.id,
        status: auctionRaStageResponses.status,
        submittedAt: auctionRaStageResponses.submittedAt,
        companyName: bidders.companyName,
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

    // Already carried into the next stage? Reversing the decision removes an
    // untouched next-stage row, so make the admin do that first.
    const nextKey = nextEnabledStageKey(stages, stageKey);
    const nextStage = nextKey ? stages.find((s) => s.stageKey === nextKey) : undefined;
    let advancedToNextStage = false;
    if (nextStage) {
      const [nextRow] = await db
        .select({ id: auctionRaStageResponses.id })
        .from(auctionRaStageResponses)
        .where(
          and(
            eq(auctionRaStageResponses.auctionRaStageId, nextStage.id),
            eq(auctionRaStageResponses.bidderId, bidderId),
          ),
        )
        .limit(1);
      advancedToNextStage = nextRow != null;
    }

    const reopenUntil = new Date(input.reopenUntil);
    const failure = checkReopenGate({
      responseStatus: response.status,
      stageEnabled: stage.enabled,
      advancedToNextStage,
      reopenUntil,
      now: new Date(),
    });
    if (failure) throw new AuctionRaStageValidationError(GATE_MESSAGES[failure]);

    const now = formatUtcNow();
    const reopenUntilIso = reopenUntil.toISOString();

    await db.transaction(async (tx) => {
      // The status guard is the claim: a concurrent reopen or submit loses.
      const claimed = await tx
        .update(auctionRaStageResponses)
        .set({
          status: "draft",
          reopenedAt: now,
          reopenedBy: userId,
          reopenReason: input.reason,
          reopenUntil: reopenUntilIso,
          reopenCount: sql`${auctionRaStageResponses.reopenCount} + 1`,
          // The quote is about to change, so the earlier review no longer applies.
          isShortlisted: null,
          rejectionReason: null,
          decidedBy: null,
          decidedAt: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(auctionRaStageResponses.id, response.id),
            eq(auctionRaStageResponses.status, "submitted"),
          ),
        )
        .returning({ id: auctionRaStageResponses.id });
      if (claimed.length === 0) {
        throw new AuctionRaStageValidationError(AuctionRaStagesErrorMessages.REOPEN_CONFLICT);
      }

      // Seed the working copy from the submission (refs keep pointing at the
      // live objects; the bidder's draft save never deletes those).
      await tx
        .delete(auctionRaStageAnswersDraft)
        .where(eq(auctionRaStageAnswersDraft.responseId, response.id));
      await tx
        .delete(auctionRaStageLotQuotesDraft)
        .where(eq(auctionRaStageLotQuotesDraft.responseId, response.id));

      const liveAnswers = await tx
        .select()
        .from(auctionRaStageAnswers)
        .where(eq(auctionRaStageAnswers.responseId, response.id));
      if (liveAnswers.length > 0) {
        await tx.insert(auctionRaStageAnswersDraft).values(
          liveAnswers.map((a) => ({
            responseId: a.responseId,
            stageQuestionId: a.stageQuestionId,
            valueText: a.valueText,
            valueChoices: a.valueChoices,
            fileRefs: a.fileRefs,
          })),
        );
      }
      const liveQuotes = await tx
        .select()
        .from(auctionRaStageLotQuotes)
        .where(eq(auctionRaStageLotQuotes.responseId, response.id));
      if (liveQuotes.length > 0) {
        await tx.insert(auctionRaStageLotQuotesDraft).values(
          liveQuotes.map((q) => ({
            responseId: q.responseId,
            lotId: q.lotId,
            amount: q.amount,
            createdAt: now,
          })),
        );
      }

      await tx.insert(auctionRaStageResponseLogs).values({
        responseId: response.id,
        event: "reopened",
        reason: input.reason,
        reopenUntil: reopenUntilIso,
        previousSubmittedAt: response.submittedAt,
        actorUserId: userId,
        createdAt: now,
      });
    });

    const email = (await bidderEmailsByBidderId([bidderId])).get(bidderId);
    if (email) {
      const stageLabel = STAGE_LABEL[stageKey];
      await enqueueEmails([
        {
          notificationId: NOTIFICATION_TYPE_AUCTION_RA_STAGE_REOPENED,
          emailTo: email,
          subject: buildRaStageReopenSubject(stageLabel),
          emailBody: buildRaStageReopenHtml(
            response.companyName,
            stageLabel,
            input.reason,
            formatDateTime(reopenUntil),
          ),
          sourceType: EMAIL_SOURCE_TYPE_AUCTION_RA_STAGE_REOPENED,
          sourceId: auctionId,
          enqueuedBy: userId,
        },
      ]);
    }
  },

  /** Withdraws a reopen: the bidder's submission stands exactly as it was. */
  async cancelReopen(
    auctionId: number,
    stageKey: AuctionRaStageKey,
    bidderId: number,
    userId: number,
  ): Promise<void> {
    await requireReverseAuction(auctionId);
    const stages = await ensureStagesExist(auctionId);
    const stage = stages.find((s) => s.stageKey === stageKey);
    if (!stage) throw new AuctionRaStageNotFoundError();

    const [response] = await db
      .select({
        id: auctionRaStageResponses.id,
        status: auctionRaStageResponses.status,
        submittedAt: auctionRaStageResponses.submittedAt,
        reopenedAt: auctionRaStageResponses.reopenedAt,
        reopenReason: auctionRaStageResponses.reopenReason,
        reopenUntil: auctionRaStageResponses.reopenUntil,
      })
      .from(auctionRaStageResponses)
      .where(
        and(
          eq(auctionRaStageResponses.auctionRaStageId, stage.id),
          eq(auctionRaStageResponses.bidderId, bidderId),
        ),
      )
      .limit(1);
    if (!response) throw new AuctionRaStageNotFoundError();
    if (response.status !== "draft" || response.reopenedAt == null) {
      throw new AuctionRaStageValidationError(AuctionRaStagesErrorMessages.REOPEN_NOT_ACTIVE);
    }

    const now = formatUtcNow();
    const keys = await db.transaction((tx) =>
      revertToSubmitted(
        tx,
        response,
        { auctionId, stageKey, bidderId },
        "reopen_cancelled",
        userId,
        now,
      ),
    );
    await deleteObjectsQuietly(keys);
  },

  /**
   * Restores every reopened response whose deadline has passed, or whose
   * auction is no longer published (a closed auction closes every stage, so a
   * reopen cannot outlive it). Run from the lifecycle tick.
   */
  async expireReopened(filter?: { auctionId?: number }): Promise<number> {
    const now = formatUtcNow();
    const due = await db
      .select({
        id: auctionRaStageResponses.id,
        bidderId: auctionRaStageResponses.bidderId,
        submittedAt: auctionRaStageResponses.submittedAt,
        reopenReason: auctionRaStageResponses.reopenReason,
        reopenUntil: auctionRaStageResponses.reopenUntil,
        auctionId: auctionRaStages.auctionId,
        stageKey: auctionRaStages.stageKey,
      })
      .from(auctionRaStageResponses)
      .innerJoin(auctionRaStages, eq(auctionRaStages.id, auctionRaStageResponses.auctionRaStageId))
      .innerJoin(auctions, eq(auctions.id, auctionRaStages.auctionId))
      .where(
        and(
          eq(auctionRaStageResponses.status, "draft"),
          sql`${auctionRaStageResponses.reopenedAt} is not null`,
          filter?.auctionId ? eq(auctionRaStages.auctionId, filter.auctionId) : undefined,
          sql`(${auctionRaStageResponses.reopenUntil} <= ${now} or ${auctions.status} <> 'published')`,
        ),
      );

    let expired = 0;
    for (const row of due) {
      const keys = await db.transaction(async (tx) => {
        // Re-check inside the transaction: the bidder may have just resubmitted.
        const [still] = await tx
          .select({ id: auctionRaStageResponses.id })
          .from(auctionRaStageResponses)
          .where(
            and(
              eq(auctionRaStageResponses.id, row.id),
              eq(auctionRaStageResponses.status, "draft"),
              sql`${auctionRaStageResponses.reopenedAt} is not null`,
            ),
          )
          .for("update");
        if (!still) return null;
        return revertToSubmitted(
          tx,
          row,
          { auctionId: row.auctionId, stageKey: row.stageKey, bidderId: row.bidderId },
          "reopen_expired",
          null,
          now,
        );
      });
      if (keys) {
        expired += 1;
        await deleteObjectsQuietly(keys);
      }
    }
    return expired;
  },
};
