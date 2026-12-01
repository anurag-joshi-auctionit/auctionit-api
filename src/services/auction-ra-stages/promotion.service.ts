import { formatUtcNow } from "../../shared/date.js";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db/index.js";
import { auctionRaStageInvitedBidders } from "../../db/schema/auction-ra-stage-invitations.js";
import { auctionRaStageResponses } from "../../db/schema/auction-ra-stage-responses.js";
import { bidders } from "../../db/schema/bidders.js";
import { EMAIL_SOURCE_TYPE_AUCTION_RA_STAGE_INVITE } from "../../db/schema/notification-email-logs.js";
import { NOTIFICATION_TYPE_AUCTION_RA_STAGE_INVITE } from "../../db/schema/notification-types.js";
import type { AuctionRaStageKey } from "../../db/schema/question-templates.js";
import {
  buildRaStageInviteHtml,
  buildRaStageInviteSubject,
} from "../../lib/auction-ra-stages/invite-email-template.js";
import { partitionByPresence } from "../../lib/auction-ra-stages/carry-forward.js";
import { AuctionRaStagesErrorMessages } from "../../messages/auction-ra-stages/messages.js";
import { enqueueEmails } from "../email-dispatch.service.js";
import { requirePublishedReverseAuction } from "./auction-context.js";
import { ensureStagesExist, previousEnabledStageKey } from "./dto.js";
import { AuctionRaStageValidationError } from "./errors.js";
import {
  STAGE_LABEL,
  assertStageReadyForEntry,
  bidderEmailsByBidderId,
} from "./stage-entry.js";

export type CarryForwardResult = {
  sourceStageKey: AuctionRaStageKey;
  promoted: number;
  skipped: number;
};

export const auctionRaStagesPromotionService = {
  /**
   * Places every bidder shortlisted in the previous enabled stage into
   * `targetStageKey`, as an `invited` response row — the row IS the bidder's
   * membership of a stage, and the bidder's own stage list is built from it.
   *
   * This is a deliberate, explicit admin action rather than a side effect of
   * shortlisting: in practice stages are configured one at a time, so at the
   * moment a bidder is shortlisted the next stage usually does not exist as an
   * enabled stage yet. Running it is idempotent — bidders already present are
   * reported as `skipped` and are neither duplicated nor re-emailed — so it can
   * safely be re-run as further bidders are shortlisted.
   */
  async carryForwardShortlisted(
    auctionId: number,
    targetStageKey: AuctionRaStageKey,
    userId: number,
  ): Promise<CarryForwardResult> {
    await requirePublishedReverseAuction(auctionId);
    const stageRows = await ensureStagesExist(auctionId);

    const targetStage = stageRows.find((r) => r.stageKey === targetStageKey);
    if (!targetStage) {
      throw new AuctionRaStageValidationError(AuctionRaStagesErrorMessages.STAGE_NOT_FOUND);
    }

    // Checked before the source lookup so a target that is skipped, closed or
    // unconfigured says so, rather than reporting whatever is wrong upstream.
    await assertStageReadyForEntry(targetStage, auctionId, {
      notEnabled: AuctionRaStagesErrorMessages.CARRY_FORWARD_STAGE_NOT_ENABLED,
      closed: AuctionRaStagesErrorMessages.CARRY_FORWARD_TARGET_CLOSED,
      notPublished: AuctionRaStagesErrorMessages.CARRY_FORWARD_TARGET_NOT_PUBLISHED,
      notConfigured: AuctionRaStagesErrorMessages.CARRY_FORWARD_TARGET_NOT_CONFIGURED,
    });

    const sourceStageKey = previousEnabledStageKey(stageRows, targetStageKey);
    const sourceStage = sourceStageKey
      ? stageRows.find((r) => r.stageKey === sourceStageKey)
      : undefined;
    if (!sourceStageKey || !sourceStage) {
      throw new AuctionRaStageValidationError(
        AuctionRaStagesErrorMessages.CARRY_FORWARD_NO_PREVIOUS_STAGE,
      );
    }

    // Shortlisted in the source stage AND still actively invited to the auction:
    // a withdrawn bidder is never carried forward.
    const shortlisted = await db
      .select({
        bidderId: auctionRaStageResponses.bidderId,
        companyName: bidders.companyName,
      })
      .from(auctionRaStageResponses)
      .innerJoin(bidders, eq(bidders.id, auctionRaStageResponses.bidderId))
      .innerJoin(
        auctionRaStageInvitedBidders,
        and(
          eq(auctionRaStageInvitedBidders.bidderId, auctionRaStageResponses.bidderId),
          eq(auctionRaStageInvitedBidders.auctionId, auctionId),
          eq(auctionRaStageInvitedBidders.isActive, true),
        ),
      )
      .where(
        and(
          eq(auctionRaStageResponses.auctionRaStageId, sourceStage.id),
          eq(auctionRaStageResponses.isShortlisted, true),
        ),
      );

    if (shortlisted.length === 0) {
      throw new AuctionRaStageValidationError(
        AuctionRaStagesErrorMessages.CARRY_FORWARD_NO_ELIGIBLE_BIDDERS,
      );
    }

    const existingRows = await db
      .select({ bidderId: auctionRaStageResponses.bidderId })
      .from(auctionRaStageResponses)
      .where(
        and(
          eq(auctionRaStageResponses.auctionRaStageId, targetStage.id),
          inArray(
            auctionRaStageResponses.bidderId,
            shortlisted.map((r) => r.bidderId),
          ),
        ),
      );
    const { toPromote } = partitionByPresence(
      shortlisted,
      new Set(existingRows.map((r) => r.bidderId)),
    );

    if (toPromote.length === 0) {
      return { sourceStageKey, promoted: 0, skipped: shortlisted.length };
    }

    const now = formatUtcNow();
    // onConflictDoNothing against the (stage, bidder) unique index keeps a
    // concurrent second click from inserting a duplicate; `inserted` is then the
    // authoritative list of who this call actually carried, so only they are mailed.
    const inserted = await db
      .insert(auctionRaStageResponses)
      .values(
        toPromote.map((r) => ({
          auctionRaStageId: targetStage.id,
          bidderId: r.bidderId,
          status: "invited" as const,
          createdAt: now,
        })),
      )
      .onConflictDoNothing()
      .returning({ bidderId: auctionRaStageResponses.bidderId });

    const insertedIds = new Set(inserted.map((r) => r.bidderId));
    const mailed = toPromote.filter((r) => insertedIds.has(r.bidderId));

    if (mailed.length > 0) {
      const stageLabel = STAGE_LABEL[targetStageKey];
      const emailByBidderId = await bidderEmailsByBidderId(mailed.map((r) => r.bidderId));
      const emails = mailed
        .map((r) => ({ row: r, email: emailByBidderId.get(r.bidderId) }))
        .filter((e): e is { row: (typeof mailed)[number]; email: string } => !!e.email)
        .map((e) => ({
          notificationId: NOTIFICATION_TYPE_AUCTION_RA_STAGE_INVITE,
          emailTo: e.email,
          subject: buildRaStageInviteSubject(stageLabel),
          emailBody: buildRaStageInviteHtml(e.row.companyName, stageLabel),
          sourceType: EMAIL_SOURCE_TYPE_AUCTION_RA_STAGE_INVITE,
          sourceId: auctionId,
          enqueuedBy: userId,
        }));
      if (emails.length > 0) await enqueueEmails(emails);
    }

    return {
      sourceStageKey,
      promoted: inserted.length,
      skipped: shortlisted.length - inserted.length,
    };
  },
};
