import { formatUtcNow } from "../../shared/date.js";
import { and, eq, inArray, isNotNull, notInArray, or, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import { auctionRaStageInvitedBidders } from "../../db/schema/auction-ra-stage-invitations.js";
import { auctionRaStageResponses } from "../../db/schema/auction-ra-stage-responses.js";
import { auctionRaStages } from "../../db/schema/auction-ra-stages.js";
import { bidders } from "../../db/schema/bidders.js";
import { materials } from "../../db/schema/materials.js";
import { users } from "../../db/schema/users.js";
import {
  AUCTION_RA_STAGE_KEYS,
  type AuctionRaStageKey,
} from "../../db/schema/question-templates.js";
import type { InviteBiddersInput } from "../../lib/auction-ra-stages/schemas.js";
import { blockedBidderIdsForClient } from "../../lib/bidders/blocked-for-client.js";
import { AuctionRaStagesErrorMessages, AuctionRaStagesValidationMessages } from "../../messages/auction-ra-stages/messages.js";
import { requireReverseAuction, requireEditableReverseAuction } from "./auction-context.js";
import {
  STAGE_LABEL,
  assertStageReadyForEntry,
  bidderEmailsByBidderId,
} from "./stage-entry.js";
import { earliestEnabledStageKey, ensureStagesExist } from "./dto.js";
import { AuctionRaStageValidationError } from "./errors.js";
import { enqueueEmails } from "../email-dispatch.service.js";
import {
  buildRaStageInviteHtml,
  buildRaStageInviteSubject,
} from "../../lib/auction-ra-stages/invite-email-template.js";
import { NOTIFICATION_TYPE_AUCTION_RA_STAGE_INVITE } from "../../db/schema/notification-types.js";
import { EMAIL_SOURCE_TYPE_AUCTION_RA_STAGE_INVITE } from "../../db/schema/notification-email-logs.js";

export type InvitableBidderDto = {
  bidderId: number;
  companyName: string;
  materials: string[];
  /** The bidder's location, so the invite dialog can filter on it client-side
   * — its Locations picker is multi-select, which the single-value query
   * parameter can't express. */
  city: string | null;
};

export type InvitedBidderDto = {
  bidderId: number;
  companyName: string;
  invitedBy: string;
  invitedAt: string;
  entryStages: string[];
  hasSubmitted: boolean;
};

async function activeInvitedBidderIds(auctionId: number): Promise<number[]> {
  const rows = await db
    .select({ bidderId: auctionRaStageInvitedBidders.bidderId })
    .from(auctionRaStageInvitedBidders)
    .where(
      and(
        eq(auctionRaStageInvitedBidders.auctionId, auctionId),
        eq(auctionRaStageInvitedBidders.isActive, true),
      ),
    );
  return rows.map((r) => r.bidderId);
}

export const auctionRaStagesInvitationsService = {
  async listInvitable(
    auctionId: number,
    filters: { material?: string; location?: string },
  ): Promise<InvitableBidderDto[]> {
    const ctx = await requireReverseAuction(auctionId);
    const alreadyInvited = await activeInvitedBidderIds(auctionId);

    let materialId: number | undefined;
    if (filters.material) {
      const [m] = await db
        .select({ id: materials.id })
        .from(materials)
        .where(eq(materials.label, filters.material))
        .limit(1);
      materialId = m?.id;
    }

    const conditions = [eq(bidders.isActive, true), eq(bidders.isVerified, true)];
    if (alreadyInvited.length > 0) conditions.push(notInArray(bidders.id, alreadyInvited));
    if (filters.location) conditions.push(eq(bidders.city, filters.location));

    const rows = await db
      .select({
        id: bidders.id,
        companyName: bidders.companyName,
        materials: bidders.materials,
        city: bidders.city,
      })
      .from(bidders)
      .where(and(...conditions));

    const filtered =
      materialId != null ? rows.filter((r) => r.materials.includes(materialId!)) : rows;

    const blocked = await blockedBidderIdsForClient(ctx.clientId, filtered.map((r) => r.id));
    const eligible = filtered.filter((r) => !blocked.has(r.id));

    const allMaterialIds = [...new Set(eligible.flatMap((r) => r.materials))];
    const materialRows = allMaterialIds.length
      ? await db.select().from(materials).where(inArray(materials.id, allMaterialIds))
      : [];
    const materialLabelById = new Map(materialRows.map((m) => [m.id, m.label]));

    return eligible.map((r) => ({
      bidderId: r.id,
      companyName: r.companyName,
      materials: r.materials.map((id) => materialLabelById.get(id) ?? `#${id}`),
      city: r.city ?? null,
    }));
  },

  async listInviteFilterOptions(
    auctionId: number,
  ): Promise<{ materials: { value: string; label: string }[]; locations: { value: string; label: string }[] }> {
    await requireReverseAuction(auctionId);
    const alreadyInvited = await activeInvitedBidderIds(auctionId);
    const conditions = [eq(bidders.isActive, true), eq(bidders.isVerified, true)];
    if (alreadyInvited.length > 0) conditions.push(notInArray(bidders.id, alreadyInvited));

    const rows = await db
      .select({ materials: bidders.materials, city: bidders.city })
      .from(bidders)
      .where(and(...conditions));

    const materialIds = [...new Set(rows.flatMap((r) => r.materials))];
    const materialRows = materialIds.length
      ? await db.select().from(materials).where(inArray(materials.id, materialIds))
      : [];

    const cities = [...new Set(rows.map((r) => r.city).filter((c): c is string => !!c))].sort();

    return {
      materials: materialRows
        .map((m) => ({ value: m.label, label: m.label }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      locations: cities.map((c) => ({ value: c, label: c })),
    };
  },

  async listInvited(auctionId: number): Promise<InvitedBidderDto[]> {
    await requireReverseAuction(auctionId);
    const stageIds = await db
      .select({ id: auctionRaStages.id })
      .from(auctionRaStages)
      .where(eq(auctionRaStages.auctionId, auctionId));

    const rows = await db
      .select({
        bidderId: auctionRaStageInvitedBidders.bidderId,
        companyName: bidders.companyName,
        invitedByName: users.name,
        invitedAt: auctionRaStageInvitedBidders.invitedAt,
        entryStage: auctionRaStageInvitedBidders.entryStage,
      })
      .from(auctionRaStageInvitedBidders)
      .innerJoin(bidders, eq(bidders.id, auctionRaStageInvitedBidders.bidderId))
      .innerJoin(users, eq(users.id, auctionRaStageInvitedBidders.invitedBy))
      .where(
        and(
          eq(auctionRaStageInvitedBidders.auctionId, auctionId),
          eq(auctionRaStageInvitedBidders.isActive, true),
        ),
      );

    const submittedBidderIds =
      stageIds.length > 0
        ? new Set(
            (
              await db
                .selectDistinct({ bidderId: auctionRaStageResponses.bidderId })
                .from(auctionRaStageResponses)
                .where(
                  and(
                    inArray(
                      auctionRaStageResponses.auctionRaStageId,
                      stageIds.map((s) => s.id),
                    ),
                    eq(auctionRaStageResponses.status, "submitted"),
                  ),
                )
            ).map((r) => r.bidderId),
          )
        : new Set<number>();

    return rows.map((r) => ({
      bidderId: r.bidderId,
      companyName: r.companyName,
      invitedBy: r.invitedByName,
      invitedAt: r.invitedAt,
      entryStages: r.entryStage ? [STAGE_LABEL[r.entryStage]] : [],
      hasSubmitted: submittedBidderIds.has(r.bidderId),
    }));
  },

  async invite(auctionId: number, input: InviteBiddersInput, userId: number): Promise<void> {
    await requireEditableReverseAuction(auctionId);
    const stageRows = await ensureStagesExist(auctionId);
    // A plain invite always enters at the FIRST enabled stage, even when that
    // stage has closed — it does not quietly fall through to the next open one.
    // Entering later means skipping a stage's qualification, which the admin
    // has to choose deliberately by picking an entry stage (Advanced invite).
    // The gate below turns a closed first stage into "reopen it, or choose".
    const entryStage = input.entryStage ?? earliestEnabledStageKey(stageRows);
    if (!entryStage) {
      throw new AuctionRaStageValidationError(
        AuctionRaStagesValidationMessages.SELECT_ENTRY_STAGE_REQUIRED,
      );
    }
    const entryStageRow = stageRows.find((r) => r.stageKey === entryStage);
    if (!entryStageRow) {
      throw new AuctionRaStageValidationError(
        AuctionRaStagesValidationMessages.SELECT_ENTRY_STAGE_REQUIRED,
      );
    }
    await assertStageReadyForEntry(entryStageRow, auctionId, {
      notEnabled: AuctionRaStagesErrorMessages.ENTRY_STAGE_NOT_ENABLED,
      closed: AuctionRaStagesErrorMessages.ENTRY_STAGE_CLOSED,
      notPublished: AuctionRaStagesErrorMessages.ENTRY_STAGE_NOT_PUBLISHED,
      notConfigured: AuctionRaStagesErrorMessages.ENTRY_STAGE_NOT_CONFIGURED,
    });

    const now = formatUtcNow();
    const bidderRows = await db
      .select({ id: bidders.id, companyName: bidders.companyName })
      .from(bidders)
      .where(inArray(bidders.id, input.bidderIds));
    const emailByBidderId = await bidderEmailsByBidderId(input.bidderIds);

    for (const bidderRow of bidderRows) {
      const [existing] = await db
        .select({ id: auctionRaStageInvitedBidders.id })
        .from(auctionRaStageInvitedBidders)
        .where(
          and(
            eq(auctionRaStageInvitedBidders.auctionId, auctionId),
            eq(auctionRaStageInvitedBidders.bidderId, bidderRow.id),
            eq(auctionRaStageInvitedBidders.isActive, true),
          ),
        )
        .limit(1);
      if (existing) continue;

      await db.transaction(async (tx) => {
        await tx.insert(auctionRaStageInvitedBidders).values({
          auctionId,
          bidderId: bidderRow.id,
          entryStage: entryStage,
          invitedBy: userId,
          invitedAt: now,
        });

        await tx
          .insert(auctionRaStageResponses)
          .values({
            auctionRaStageId: entryStageRow.id,
            bidderId: bidderRow.id,
            status: "invited",
            createdAt: now,
          })
          .onConflictDoUpdate({
            target: [auctionRaStageResponses.auctionRaStageId, auctionRaStageResponses.bidderId],
            set: {
              status: sql`'invited'`,
              submittedAt: null,
              isShortlisted: null,
              rejectionReason: null,
              decidedBy: null,
              decidedAt: null,
              updatedAt: now,
            },
          });
      });

      const email = emailByBidderId.get(bidderRow.id);
      if (email) {
        await enqueueEmails([
          {
            notificationId: NOTIFICATION_TYPE_AUCTION_RA_STAGE_INVITE,
            emailTo: email,
            subject: buildRaStageInviteSubject(STAGE_LABEL[entryStage]),
            emailBody: buildRaStageInviteHtml(bidderRow.companyName, STAGE_LABEL[entryStage]),
            sourceType: EMAIL_SOURCE_TYPE_AUCTION_RA_STAGE_INVITE,
            sourceId: auctionId,
            enqueuedBy: userId,
          },
        ]);
      }
    }
  },

  async withdraw(auctionId: number, bidderId: number, userId: number): Promise<void> {
    await requireEditableReverseAuction(auctionId);
    // Block withdrawal if the bidder has already submitted any stage response.
    const stageIds = await db
      .select({ id: auctionRaStages.id })
      .from(auctionRaStages)
      .where(eq(auctionRaStages.auctionId, auctionId));
    if (stageIds.length > 0) {
      const [submitted] = await db
        .select({ id: auctionRaStageResponses.id })
        .from(auctionRaStageResponses)
        .where(
          and(
            eq(auctionRaStageResponses.bidderId, bidderId),
            inArray(auctionRaStageResponses.auctionRaStageId, stageIds.map((s) => s.id)),
            // A reopened response is a draft by status but still holds a submission.
            or(
              eq(auctionRaStageResponses.status, "submitted"),
              isNotNull(auctionRaStageResponses.reopenedAt),
            ),
          ),
        )
        .limit(1);
      if (submitted) {
        throw new AuctionRaStageValidationError(
          AuctionRaStagesErrorMessages.CANNOT_WITHDRAW_SUBMITTED_BIDDER,
        );
      }
    }
    const now = formatUtcNow();
    await db.transaction(async (tx) => {
      await tx
        .update(auctionRaStageInvitedBidders)
        .set({ isActive: false, withdrawnAt: now, withdrawnBy: userId })
        .where(
          and(
            eq(auctionRaStageInvitedBidders.auctionId, auctionId),
            eq(auctionRaStageInvitedBidders.bidderId, bidderId),
            eq(auctionRaStageInvitedBidders.isActive, true),
          ),
        );
      // Remove unsubmitted response rows so re-inviting the same bidder later
      // doesn't hit the unique (auctionRaStageId, bidderId) constraint.
      const stageIds = await tx
        .select({ id: auctionRaStages.id })
        .from(auctionRaStages)
        .where(eq(auctionRaStages.auctionId, auctionId));
      if (stageIds.length > 0) {
        await tx
          .delete(auctionRaStageResponses)
          .where(
            and(
              eq(auctionRaStageResponses.bidderId, bidderId),
              inArray(
                auctionRaStageResponses.auctionRaStageId,
                stageIds.map((r) => r.id),
              ),
              inArray(auctionRaStageResponses.status, ["invited", "draft"]),
            ),
          );
      }
    });
  },

  /**
   * Takes one bidder out of one stage, leaving the rest of their auction alone.
   *
   * `withdraw` is auction-wide and refuses anyone who has submitted anywhere,
   * which makes it useless for clearing a stage: a bidder who submitted RFP and
   * was then carried forward into RFQ could never be removed from RFQ, so RFQ
   * could never be skipped. This is the narrow door that keeps that reachable.
   */
  async removeFromStage(
    auctionId: number,
    stageKey: AuctionRaStageKey,
    bidderId: number,
    userId: number,
  ): Promise<void> {
    await requireEditableReverseAuction(auctionId);
    const stageRows = await ensureStagesExist(auctionId);
    const stage = stageRows.find((r) => r.stageKey === stageKey);
    if (!stage) {
      throw new AuctionRaStageValidationError(AuctionRaStagesErrorMessages.STAGE_NOT_FOUND);
    }

    const [response] = await db
      .select({
        id: auctionRaStageResponses.id,
        status: auctionRaStageResponses.status,
        reopenedAt: auctionRaStageResponses.reopenedAt,
      })
      .from(auctionRaStageResponses)
      .where(
        and(
          eq(auctionRaStageResponses.auctionRaStageId, stage.id),
          eq(auctionRaStageResponses.bidderId, bidderId),
        ),
      )
      .limit(1);
    if (!response) {
      throw new AuctionRaStageValidationError(
        AuctionRaStagesErrorMessages.BIDDER_NOT_INVITED,
      );
    }
    if (response.status === "submitted" || response.reopenedAt != null) {
      throw new AuctionRaStageValidationError(
        AuctionRaStagesErrorMessages.CANNOT_REMOVE_SUBMITTED_STAGE_RESPONSE,
      );
    }

    const now = formatUtcNow();
    await db.transaction(async (tx) => {
      await tx
        .delete(auctionRaStageResponses)
        .where(eq(auctionRaStageResponses.id, response.id));

      // What is left of this bidder's presence in the auction decides whether
      // the invitation itself survives, and where it should now point.
      const remaining = await tx
        .select({ stageKey: auctionRaStages.stageKey })
        .from(auctionRaStageResponses)
        .innerJoin(
          auctionRaStages,
          eq(auctionRaStages.id, auctionRaStageResponses.auctionRaStageId),
        )
        .where(
          and(
            eq(auctionRaStages.auctionId, auctionId),
            eq(auctionRaStageResponses.bidderId, bidderId),
          ),
        );

      if (remaining.length === 0) {
        await tx
          .update(auctionRaStageInvitedBidders)
          .set({ isActive: false, withdrawnAt: now, withdrawnBy: userId })
          .where(
            and(
              eq(auctionRaStageInvitedBidders.auctionId, auctionId),
              eq(auctionRaStageInvitedBidders.bidderId, bidderId),
              eq(auctionRaStageInvitedBidders.isActive, true),
            ),
          );
        return;
      }

      // The invitation's entryStage is what the bidder's own stage list reads,
      // so it must never point at a stage they have just left.
      const earliestRemaining = AUCTION_RA_STAGE_KEYS.find((key) =>
        remaining.some((r) => r.stageKey === key),
      );
      if (earliestRemaining) {
        await tx
          .update(auctionRaStageInvitedBidders)
          .set({ entryStage: earliestRemaining })
          .where(
            and(
              eq(auctionRaStageInvitedBidders.auctionId, auctionId),
              eq(auctionRaStageInvitedBidders.bidderId, bidderId),
              eq(auctionRaStageInvitedBidders.isActive, true),
              eq(auctionRaStageInvitedBidders.entryStage, stageKey),
            ),
          );
      }
    });
  },
};
