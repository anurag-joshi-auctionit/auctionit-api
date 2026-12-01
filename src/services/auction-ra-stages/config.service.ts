import { formatUtcNow } from "../../shared/date.js";
import { and, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { auctionRaStages } from "../../db/schema/auction-ra-stages.js";
import { type AuctionRaStageKey } from "../../db/schema/question-templates.js";
import { auctions } from "../../db/schema/auctions.js";
import { clients } from "../../db/schema/clients.js";
import type { SaveStagesConfigInput } from "../../lib/auction-ra-stages/schemas.js";
import { AuctionRaStageToggleMessages } from "../../messages/auction-ra-stages/messages.js";
import { stageToggleBlock } from "../../lib/auction-ra-stages/stage-toggle-gate.js";
import { requireReverseAuction, requireEditableReverseAuction } from "./auction-context.js";
import {
  EMPTY_STAGE_BIDDER_COUNTS,
  ensureStagesExist,
  hasBiddingStarted,
  loadStagesDto,
  stageBidderCountsByStageId,
  type AuctionRaStagesDto,
} from "./dto.js";
import { AuctionRaStageValidationError } from "./errors.js";
import { runRaStageLifecycleSync } from "./lifecycle-tick.service.js";
import { STAGE_LABEL } from "./stage-entry.js";

export type ActiveRaAuctionDto = {
  auctionId: number;
  auctionNumber: string | null;
  clientName: string | null;
  enabledStages: AuctionRaStageKey[];
};

export const auctionRaStagesConfigService = {
  async listActiveAuctions(): Promise<ActiveRaAuctionDto[]> {
    const rows = await db
      .select({
        auctionId: auctions.id,
        auctionNumber: auctions.auctionNumber,
        clientName: clients.companyName,
        stageKey: auctionRaStages.stageKey,
      })
      .from(auctionRaStages)
      .innerJoin(auctions, eq(auctionRaStages.auctionId, auctions.id))
      .leftJoin(clients, eq(auctions.clientId, clients.id))
      .where(
        and(
          eq(auctionRaStages.enabled, true),
          eq(auctions.status, "published"),
          eq(auctions.isActive, true),
        ),
      )
      .orderBy(auctions.auctionNumber, auctionRaStages.stageKey);

    const map = new Map<number, ActiveRaAuctionDto>();
    for (const r of rows) {
      let entry = map.get(r.auctionId);
      if (!entry) {
        entry = {
          auctionId: r.auctionId,
          auctionNumber: r.auctionNumber,
          clientName: r.clientName ?? null,
          enabledStages: [],
        };
        map.set(r.auctionId, entry);
      }
      entry.enabledStages.push(r.stageKey);
    }
    return [...map.values()];
  },

  async getStages(auctionId: number): Promise<AuctionRaStagesDto> {
    const ctx = await requireReverseAuction(auctionId);
    return loadStagesDto(auctionId, ctx);
  },

  async saveConfig(
    auctionId: number,
    input: SaveStagesConfigInput,
    userId: number,
  ): Promise<AuctionRaStagesDto> {
    const ctx = await requireEditableReverseAuction(auctionId);
    const rows = await ensureStagesExist(auctionId);
    const now = formatUtcNow();

    // The settings sheet posts all three keys every time, so only the stages
    // whose value actually moves are gated — re-saving an untouched form must
    // never fail on a stage the admin did not ask to change.
    const changes = rows
      .map((row) => ({ row, enabled: input.enabledKeys.includes(row.stageKey) }))
      .filter(({ row, enabled }) => enabled !== row.enabled);
    if (changes.length === 0) return loadStagesDto(auctionId, ctx);

    const counts = await stageBidderCountsByStageId(
      auctionId,
      changes.map(({ row }) => row.id),
    );
    const biddingStarted = hasBiddingStarted(ctx);

    for (const { row, enabled } of changes) {
      const blocked = stageToggleBlock(
        {
          auctionStatus: ctx.auctionStatus,
          biddingStarted,
          ...(counts.get(row.id) ?? EMPTY_STAGE_BIDDER_COUNTS),
        },
        enabled,
      );
      if (blocked) {
        // Refused out loud, not skipped: a silent no-op left the toggle
        // snapping back with nothing to explain it.
        throw new AuctionRaStageValidationError(
          AuctionRaStageToggleMessages[blocked](
            STAGE_LABEL[row.stageKey],
            counts.get(row.id)?.invitedCount ?? 0,
          ),
        );
      }
    }

    await db.transaction(async (tx) => {
      for (const { row, enabled } of changes) {
        await tx
          .update(auctionRaStages)
          .set({ enabled, updatedAt: now, updatedBy: userId })
          .where(eq(auctionRaStages.id, row.id));
      }
    });

    // Statuses are machine-owned and every lifecycle statement filters on
    // `enabled`, so a stage just switched on keeps `draft` until the next
    // sweep. Without this, inviting right after enabling fails for up to 30s
    // with "the entry stage must be published first".
    await runRaStageLifecycleSync({ auctionId });

    return loadStagesDto(auctionId, ctx);
  },
};
