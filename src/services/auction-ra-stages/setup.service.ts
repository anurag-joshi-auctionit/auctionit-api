import { AuctionRaStagesErrorMessages, AuctionRaStagesValidationMessages } from "../../messages/auction-ra-stages/messages.js";
import { formatUtcNow } from "../../shared/date.js";
import { sameInstant } from "../../lib/field-changes.js";
import { eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { auctionRaStageQuestions, auctionRaStages } from "../../db/schema/auction-ra-stages.js";
import type { AuctionRaStageKey } from "../../db/schema/question-templates.js";
import type { SaveStageSetupInput } from "../../lib/auction-ra-stages/schemas.js";
import { FileTypeLimitsValidationMessages } from "../../messages/masters/messages.js";
import { capAboveMasterCeiling } from "../../lib/file-type-limits/resolve.js";
import { fileTypeLimitsMasterService } from "../masters/file-type-limits.service.js";
import { requireEditableReverseAuction } from "./auction-context.js";
import {
  ensureStagesExist,
  isStageLocked,
  loadStagesDto,
  type AuctionRaStagesDto,
} from "./dto.js";
import { AuctionRaStageValidationError } from "./errors.js";
import { runRaStageLifecycleSync } from "./lifecycle-tick.service.js";
import { STAGE_LABEL } from "./stage-entry.js";

/**
 * A stage's Ends At must land before the auction starts. Stages are NOT
 * sequenced against each other — RFI, RFP and RFQ may overlap or run fully in
 * parallel; the only bound is that sourcing finishes before bidding begins.
 */
function assertEndsAtBeforeAuctionStart(endsAt: Date, auctionStartsAt: string): void {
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
      assertEndsAtBeforeAuctionStart(endsAt, ctx.auctionStartsAt);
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

    assertEndsAtBeforeAuctionStart(endsAt, ctx.auctionStartsAt);

    const fileLimits = await fileTypeLimitsMasterService.getLimitsMap();
    for (const q of input.questions) {
      if (q.answerType !== "file_upload") continue;
      const ceiling = capAboveMasterCeiling(
        q.fileUpload.allowedFileTypes,
        q.fileUpload.maxFileSizeMb,
        fileLimits,
      );
      if (ceiling != null) {
        throw new AuctionRaStageValidationError(
          FileTypeLimitsValidationMessages.QUESTION_MAX_ABOVE_MASTER(ceiling),
        );
      }
    }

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
