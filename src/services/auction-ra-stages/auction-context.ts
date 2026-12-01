import { AuctionRaStagesErrorMessages } from "../../messages/auction-ra-stages/messages.js";
import { eq, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import { auctions } from "../../db/schema/auctions.js";
import { earliestLotStartSql } from "../../lib/auctions/list-order.js";
import { AuctionNotFoundError } from "../auctions-errors.js";
import { AuctionRaStageValidationError } from "./errors.js";

export type AuctionRaStageAuctionContext = {
  auctionId: number;
  clientId: number;
  /** The auction's type. On a patch that changes it, this is the effective
   *  post-patch value, not what is still on disk. */
  auctionType: string | null;
  auctionDate: string;
  /** auctionDate combined with the earliest active lot's start time — the
   * instant the auction itself actually begins. Every enabled RA stage must
   * finish before this, regardless of auctionType. */
  auctionStartsAt: string;
  auctionStatus: string;
};

/** Load the auction's RA-stage context with no type or status gate applied. */
export async function loadAuctionRaStageContext(
  auctionId: number,
): Promise<AuctionRaStageAuctionContext> {
  const [row] = await db
    .select({
      id: auctions.id,
      clientId: auctions.clientId,
      auctionType: auctions.auctionType,
      auctionDate: auctions.auctionDate,
      status: auctions.status,
      auctionStartsAt: sql<string>`${earliestLotStartSql()}`,
    })
    .from(auctions)
    .where(eq(auctions.id, auctionId))
    .limit(1);

  if (!row) {
    throw new AuctionNotFoundError();
  }

  return {
    auctionId: row.id,
    clientId: row.clientId,
    auctionType: row.auctionType,
    auctionDate: row.auctionDate,
    auctionStartsAt: row.auctionStartsAt,
    auctionStatus: row.status,
  };
}

/** RA Stages only apply to reverse auctions — validated on every write path. */
export function assertReverseAuctionContext(
  ctx: AuctionRaStageAuctionContext,
): void {
  if (ctx.auctionType !== "reverse") {
    throw new AuctionRaStageValidationError(
      AuctionRaStagesErrorMessages.AUCTION_NOT_REVERSE_TYPE,
    );
  }
}

export function assertEditableAuctionContext(
  ctx: AuctionRaStageAuctionContext,
): void {
  if (ctx.auctionStatus !== "draft" && ctx.auctionStatus !== "published") {
    throw new AuctionRaStageValidationError(
      AuctionRaStagesErrorMessages.AUCTION_NOT_EDITABLE,
    );
  }
}

export function assertPublishedAuctionContext(
  ctx: AuctionRaStageAuctionContext,
): void {
  if (ctx.auctionStatus !== "published") {
    throw new AuctionRaStageValidationError(
      AuctionRaStagesErrorMessages.AUCTION_NOT_EDITABLE,
    );
  }
}

/**
 * `context` lets a caller that is mid-patch supply the effective post-patch
 * auction instead of re-reading the row. Without it, changing the type and the
 * stages in one submit could only ever be refused: the stage write would read
 * the type the patch was about to replace.
 */
export type RaStageContextOpts = { context?: AuctionRaStageAuctionContext };

export async function requireReverseAuction(
  auctionId: number,
  opts: RaStageContextOpts = {},
): Promise<AuctionRaStageAuctionContext> {
  const ctx = opts.context ?? (await loadAuctionRaStageContext(auctionId));
  assertReverseAuctionContext(ctx);
  return ctx;
}

/** Wraps `requireReverseAuction` and blocks writes on closed/archived auctions.
 * Used on creation-phase write paths: stage setup, config toggle, invite, withdraw. */
export async function requireEditableReverseAuction(
  auctionId: number,
  opts: RaStageContextOpts = {},
): Promise<AuctionRaStageAuctionContext> {
  const ctx = await requireReverseAuction(auctionId, opts);
  assertEditableAuctionContext(ctx);
  return ctx;
}

/** Wraps `requireReverseAuction` and enforces `published` status.
 * Used on execution-phase write paths: shortlist/reject decisions. */
export async function requirePublishedReverseAuction(
  auctionId: number,
  opts: RaStageContextOpts = {},
): Promise<AuctionRaStageAuctionContext> {
  const ctx = await requireReverseAuction(auctionId, opts);
  assertPublishedAuctionContext(ctx);
  return ctx;
}
