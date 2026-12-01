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
import {
  assertEditableAuctionContext,
  assertReverseAuctionContext,
  loadAuctionRaStageContext,
  requireReverseAuction,
  type AuctionRaStageAuctionContext,
} from "./auction-context.js";
import { diffStageEnabledFlags } from "../../lib/auction-ra-stages/stage-config-changes.js";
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
    const ctx = await loadAuctionRaStageContext(auctionId);
    const changed = await applyStageConfig(ctx, input.enabledKeys, userId);
    if (changed) {
      // Statuses are machine-owned and every lifecycle statement filters on
      // `enabled`, so a stage just switched on keeps `draft` until the next
      // sweep. Without this, inviting right after enabling fails for up to 30s
      // with "the entry stage must be published first".
      await runRaStageLifecycleSync({ auctionId });
    }
    return loadStagesDto(auctionId, ctx);
  },
};

/**
 * Apply a desired stage-enabled set.
 *
 * Diff first, gate second. The settings sheet posts all three keys on every
 * save, so gating before diffing refused saves that moved no stage at all —
 * including, on a forward auction, with the "reverse auctions only" message.
 * Returns whether anything was written.
 *
 * `ctx` is supplied rather than loaded so a caller that is mid-patch can pass
 * the effective post-patch auction (see `RaStageContextOpts`).
 */
export type PlannedStageChange = { id: number; enabled: boolean };

/**
 * Validate a desired stage-enabled set and return the writes it implies.
 *
 * Diff first, gate second. The settings sheet posts all three keys on every
 * save, so gating before diffing refused saves that moved no stage at all —
 * including, on a forward auction, with the "reverse auctions only" message.
 *
 * Reads and gates only: it throws before anything is written, so the caller can
 * commit the auction row and the stage flags in one transaction.
 *
 * `ctx` is supplied rather than loaded so a caller that is mid-patch can pass
 * the effective post-patch auction (see `RaStageContextOpts`).
 */
export async function planStageConfig(
  ctx: AuctionRaStageAuctionContext,
  enabledKeys: ReadonlyArray<AuctionRaStageKey>,
): Promise<PlannedStageChange[]> {
  const auctionId = ctx.auctionId;
  const stored = await db
    .select({
      stageKey: auctionRaStages.stageKey,
      enabled: auctionRaStages.enabled,
    })
    .from(auctionRaStages)
    .where(eq(auctionRaStages.auctionId, auctionId));

  const wanted = diffStageEnabledFlags(stored, enabledKeys);
  if (wanted.length === 0) return [];

  assertReverseAuctionContext(ctx);
  assertEditableAuctionContext(ctx);

  const rows = await ensureStagesExist(auctionId);
  const byKey = new Map(rows.map((r) => [r.stageKey, r]));
  const changes = wanted.flatMap(({ stageKey, enabled }) => {
    const row = byKey.get(stageKey);
    return row ? [{ row, enabled }] : [];
  });
  if (changes.length === 0) return [];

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

  return changes.map(({ row, enabled }) => ({ id: row.id, enabled }));
}

export async function writeStageConfig(
  changes: readonly PlannedStageChange[],
  userId: number,
  tx: Pick<typeof db, "update"> = db,
): Promise<void> {
  const now = formatUtcNow();
  for (const { id, enabled } of changes) {
    await tx
      .update(auctionRaStages)
      .set({ enabled, updatedAt: now, updatedBy: userId })
      .where(eq(auctionRaStages.id, id));
  }
}

export async function applyStageConfig(
  ctx: AuctionRaStageAuctionContext,
  enabledKeys: ReadonlyArray<AuctionRaStageKey>,
  userId: number,
  tx: Pick<typeof db, "update"> = db,
): Promise<boolean> {
  const changes = await planStageConfig(ctx, enabledKeys);
  if (changes.length === 0) return false;
  await writeStageConfig(changes, userId, tx);
  return true;
}

export async function disableAllStages(
  auctionId: number,
  userId: number,
  tx: Pick<typeof db, "update"> = db,
): Promise<void> {
  await tx
    .update(auctionRaStages)
    .set({ enabled: false, updatedAt: formatUtcNow(), updatedBy: userId })
    .where(
      and(
        eq(auctionRaStages.auctionId, auctionId),
        eq(auctionRaStages.enabled, true),
      ),
    );
}
