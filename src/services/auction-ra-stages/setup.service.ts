import { AuctionRaStagesErrorMessages, AuctionRaStagesValidationMessages } from "../../messages/auction-ra-stages/messages.js";
import { formatUtcNow } from "../../shared/date.js";
import { sameInstant } from "../../lib/field-changes.js";
import { eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { auctionRaStageQuestions, auctionRaStages } from "../../db/schema/auction-ra-stages.js";
import type { AuctionRaStageKey } from "../../db/schema/question-templates.js";
import type { SaveStageSetupInput } from "../../lib/auction-ra-stages/schemas.js";
import { requireEditableReverseAuction } from "./auction-context.js";
import {
  ensureStagesExist,
  isStageLocked,
  loadStagesDto,
  nextEnabledStageKey,
  type AuctionRaStagesDto,
} from "./dto.js";
import { AuctionRaStageValidationError } from "./errors.js";
import { runRaStageLifecycleSync } from "./lifecycle-tick.service.js";
import { STAGE_LABEL } from "./stage-entry.js";

/**
 * Where a stage's Ends At is allowed to land. Stages run one after another and
 * all of them before bidding, so a stage may not outlast the next enabled
 * stage's start, nor the auction's own.
 *
 * Both rules matter most on the reopen path: pushing a closed stage's Ends At
 * out is the sanctioned way to take late bidders, and it used to be able to
 * swallow the following stage — the auction-start check was skipped entirely
 * whenever a next stage existed, so nothing bounded it at all.
 */
function assertEndsAtWithinFlow(
  endsAt: Date,
  nextStage: { stageKey: AuctionRaStageKey; startsAt: string | null } | null,
  auctionStartsAt: string,
): void {
  if (nextStage?.startsAt && endsAt.getTime() > new Date(nextStage.startsAt).getTime()) {
    throw new AuctionRaStageValidationError(
      AuctionRaStagesValidationMessages.ENDS_AT_AFTER_NEXT_STAGE_STARTS(
        STAGE_LABEL[nextStage.stageKey],
      ),
    );
  }
  const auctionStart = new Date(auctionStartsAt);
  if (!Number.isNaN(auctionStart.getTime()) && endsAt.getTime() >= auctionStart.getTime()) {
    throw new AuctionRaStageValidationError(
      AuctionRaStagesValidationMessages.ENDS_AT_AFTER_AUCTION_START,
    );
  }
}

export const auctionRaStagesSetupService = {
  async saveStageSetup(
    auctionId: number,
    stageKey: AuctionRaStageKey,
    input: SaveStageSetupInput,
    userId: number,
  ): Promise<AuctionRaStagesDto> {
    const ctx = await requireEditableReverseAuction(auctionId);
    const rows = await ensureStagesExist(auctionId);
    const stage = rows.find((r) => r.stageKey === stageKey);
    if (!stage) throw new AuctionRaStageValidationError(AuctionRaStagesErrorMessages.STAGE_NOT_FOUND);
    const locked = await isStageLocked(stage.id);

    if (locked) {
      // Questions and startsAt are locked — only endsAt may be updated.
      // A resend of the unchanged value is accepted (the panel posts the whole
      // stage every time); a real move is refused out loud rather than being
      // dropped on the floor, which looked like a successful save.
      if (!sameInstant(input.startsAt, stage.startsAt)) {
        throw new AuctionRaStageValidationError(
          AuctionRaStagesErrorMessages.STAGE_LOCKED,
        );
      }
      const endsAt = new Date(input.endsAt);
      if (Number.isNaN(endsAt.getTime())) {
        throw new AuctionRaStageValidationError(AuctionRaStagesValidationMessages.ENDS_AT_REQUIRED);
      }
      if (stage.startsAt && endsAt.getTime() <= new Date(stage.startsAt).getTime()) {
        throw new AuctionRaStageValidationError(AuctionRaStagesValidationMessages.ENDS_AT_BEFORE_STARTS_AT);
      }
      const nextKey = nextEnabledStageKey(rows, stageKey);
      const nextStage = nextKey ? rows.find((r) => r.stageKey === nextKey) : null;
      assertEndsAtWithinFlow(endsAt, nextStage ?? null, ctx.auctionStartsAt);
      const now = formatUtcNow();
      await db
        .update(auctionRaStages)
        .set({ endsAt: input.endsAt, updatedAt: now, updatedBy: userId })
        .where(eq(auctionRaStages.id, stage.id));
      await runRaStageLifecycleSync({ auctionId });
      return loadStagesDto(auctionId, ctx);
    }

    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (Number.isNaN(startsAt.getTime())) {
      throw new AuctionRaStageValidationError(AuctionRaStagesValidationMessages.STARTS_AT_REQUIRED);
    }
    if (Number.isNaN(endsAt.getTime())) {
      throw new AuctionRaStageValidationError(AuctionRaStagesValidationMessages.ENDS_AT_REQUIRED);
    }
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new AuctionRaStageValidationError(
        AuctionRaStagesValidationMessages.ENDS_AT_BEFORE_STARTS_AT,
      );
    }

    const nextKey = nextEnabledStageKey(rows, stageKey);
    const nextStage = nextKey ? rows.find((r) => r.stageKey === nextKey) : null;
    assertEndsAtWithinFlow(endsAt, nextStage ?? null, ctx.auctionStartsAt);

    const now = formatUtcNow();
    await db.transaction(async (tx) => {
      await tx
        .update(auctionRaStages)
        .set({
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          updatedAt: now,
          updatedBy: userId,
        })
        .where(eq(auctionRaStages.id, stage.id));

      await tx
        .delete(auctionRaStageQuestions)
        .where(eq(auctionRaStageQuestions.auctionRaStageId, stage.id));

      if (input.questions.length > 0) {
        await tx.insert(auctionRaStageQuestions).values(
          input.questions.map((q, index) => ({
            auctionRaStageId: stage.id,
            displayOrder: index,
            questionText: q.question,
            answerType: q.answerType,
            weight: q.weight,
            required: q.required,
            options: q.options.map((o) => o.value),
            fileUploadAllowedTypes: q.fileUpload.allowedFileTypes,
            fileUploadMaxFileSizeMb: q.fileUpload.maxFileSizeMb,
          })),
        );
      }
    });

    await runRaStageLifecycleSync({ auctionId });
    return loadStagesDto(auctionId, ctx);
  },
};
