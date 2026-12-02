import { formatUtcNow } from "../../shared/date.js";
import { and, asc, count, eq, inArray, isNotNull, ne, or } from "drizzle-orm";
import { db } from "../../db/index.js";
import { auctionRaStageQuestions, auctionRaStages } from "../../db/schema/auction-ra-stages.js";
import { auctionRaStageInvitedBidders } from "../../db/schema/auction-ra-stage-invitations.js";
import { auctionRaStageResponses } from "../../db/schema/auction-ra-stage-responses.js";
import {
  AUCTION_RA_STAGE_KEYS,
  type AuctionRaStageKey,
  type FileUploadType,
} from "../../db/schema/question-templates.js";
import type { FileTypeLimitsMb } from "../../lib/file-type-limits/constants.js";
import { limitsForQuestion } from "../../lib/file-type-limits/resolve.js";
import { fileTypeLimitsMasterService } from "../masters/file-type-limits.service.js";
import {
  stageToggleBlock,
  type StageToggleReason,
} from "../../lib/auction-ra-stages/stage-toggle-gate.js";
import type { AuctionRaStageAuctionContext } from "./auction-context.js";

export type AuctionRaStageQuestionDto = {
  id: string;
  question: string;
  answerType: string;
  weight: number;
  required: boolean;
  options: { value: string }[];
  fileUpload: {
    allowedFileTypes: string[];
    /** The question's own cap, if set. Never above the master limit for a type. */
    maxFileSizeMb: number | null;
    /** Effective limit per allowed type (master limit with the question cap applied). */
    maxFileSizeMbByType: Partial<Record<FileUploadType, number>>;
  };
};

/**
 * Whether this stage's enabled flag can still be flipped, and why not. Decided
 * by the same `stageToggleBlock` the write path enforces, so the admin never
 * has to re-derive the rule — it just renders the reason it is given.
 */
export type AuctionRaStageToggleDto = {
  canEnable: boolean;
  canDisable: boolean;
  blockedReason: StageToggleReason | null;
  invitedCount: number;
  draftCount: number;
  submittedCount: number;
};

export type AuctionRaStageDto = {
  key: AuctionRaStageKey;
  enabled: boolean;
  status: "draft" | "published" | "closed";
  isLocked: boolean;
  startsAt: string | null;
  endsAt: string | null;
  publishedAt: string | null;
  closedAt: string | null;
  questions: AuctionRaStageQuestionDto[];
  lineItems: [];
  toggle: AuctionRaStageToggleDto;
};

export type AuctionRaStagesDto = Record<AuctionRaStageKey, AuctionRaStageDto>;

export function questionRowToDto(
  row: typeof auctionRaStageQuestions.$inferSelect,
  limits: FileTypeLimitsMb,
): AuctionRaStageQuestionDto {
  return {
    id: String(row.id),
    question: row.questionText,
    answerType: row.answerType,
    weight: row.weight,
    required: row.required,
    options: row.options.map((value) => ({ value })),
    fileUpload: {
      allowedFileTypes: row.fileUploadAllowedTypes,
      maxFileSizeMb: row.fileUploadMaxFileSizeMb ?? null,
      maxFileSizeMbByType: limitsForQuestion(
        row.fileUploadAllowedTypes,
        row.fileUploadMaxFileSizeMb,
        limits,
      ),
    },
  };
}

export async function isStageLocked(stageId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: auctionRaStageResponses.id })
    .from(auctionRaStageResponses)
    .where(
      and(
        eq(auctionRaStageResponses.auctionRaStageId, stageId),
        inArray(auctionRaStageResponses.status, ["draft", "submitted"]),
      ),
    )
    .limit(1);
  return !!row;
}

export type StageBidderCounts = {
  invitedCount: number;
  draftCount: number;
  submittedCount: number;
};

export const EMPTY_STAGE_BIDDER_COUNTS: StageBidderCounts = {
  invitedCount: 0,
  draftCount: 0,
  submittedCount: 0,
};

/**
 * How many bidders sit in each of the given stages, by response status.
 *
 * Scoped per stage on purpose: a bidder who submitted RFP must never be the
 * reason RFQ cannot be skipped. An `invited` row counts only while the bidder's
 * invitation is still active, so a stale row can never deadlock a disable.
 */
export async function stageBidderCountsByStageId(
  auctionId: number,
  stageIds: number[],
): Promise<Map<number, StageBidderCounts>> {
  const counts = new Map<number, StageBidderCounts>(
    stageIds.map((id) => [id, { ...EMPTY_STAGE_BIDDER_COUNTS }]),
  );
  if (stageIds.length === 0) return counts;

  const rows = await db
    .select({
      stageId: auctionRaStageResponses.auctionRaStageId,
      status: auctionRaStageResponses.status,
      total: count(),
    })
    .from(auctionRaStageResponses)
    .leftJoin(
      auctionRaStageInvitedBidders,
      and(
        eq(auctionRaStageInvitedBidders.auctionId, auctionId),
        eq(auctionRaStageInvitedBidders.bidderId, auctionRaStageResponses.bidderId),
        eq(auctionRaStageInvitedBidders.isActive, true),
      ),
    )
    .where(
      and(
        inArray(auctionRaStageResponses.auctionRaStageId, stageIds),
        or(
          ne(auctionRaStageResponses.status, "invited"),
          isNotNull(auctionRaStageInvitedBidders.id),
        ),
      ),
    )
    .groupBy(auctionRaStageResponses.auctionRaStageId, auctionRaStageResponses.status);

  for (const row of rows) {
    const entry = counts.get(row.stageId);
    if (!entry) continue;
    if (row.status === "invited") entry.invitedCount = row.total;
    else if (row.status === "draft") entry.draftCount = row.total;
    else if (row.status === "submitted") entry.submittedCount = row.total;
  }
  return counts;
}

/** True once the auction itself has begun — the stage flow is history by then. */
export function hasBiddingStarted(
  ctx: Pick<AuctionRaStageAuctionContext, "auctionStartsAt">,
  now = new Date(),
): boolean {
  if (!ctx.auctionStartsAt) return false;
  const startsAt = new Date(ctx.auctionStartsAt).getTime();
  return Number.isNaN(startsAt) ? false : now.getTime() >= startsAt;
}

/** Creates any missing rfi/rfp/rfq rows for the auction, then returns all three. */
export async function ensureStagesExist(
  auctionId: number,
): Promise<(typeof auctionRaStages.$inferSelect)[]> {
  const existing = await db
    .select()
    .from(auctionRaStages)
    .where(eq(auctionRaStages.auctionId, auctionId));

  const existingKeys = new Set(existing.map((r) => r.stageKey));
  const missing = AUCTION_RA_STAGE_KEYS.filter((k) => !existingKeys.has(k));
  if (missing.length === 0) return existing;

  const now = formatUtcNow();
  await db
    .insert(auctionRaStages)
    .values(
      missing.map((key) => ({
        auctionId,
        stageKey: key,
        enabled: false,
        status: "draft" as const,
        createdAt: now,
      })),
    )
    .onConflictDoNothing();

  // Re-fetch: onConflictDoNothing won't return skipped rows, and a concurrent
  // request may have inserted the rows we thought were missing.
  return db.select().from(auctionRaStages).where(eq(auctionRaStages.auctionId, auctionId));
}

/**
 * `ctx` is threaded in rather than re-fetched: every caller already loaded it
 * through one of the `require*ReverseAuction` guards, and the toggle rules need
 * the auction's own status and start time.
 */
export async function loadStagesDto(
  auctionId: number,
  ctx: Pick<AuctionRaStageAuctionContext, "auctionStatus" | "auctionStartsAt">,
): Promise<AuctionRaStagesDto> {
  const rows = await ensureStagesExist(auctionId);
  const ids = rows.map((r) => r.id);
  const biddingStarted = hasBiddingStarted(ctx);

  const [questionRows, submittedRows, bidderCounts, fileLimits] = await Promise.all([
    ids.length
      ? db
          .select()
          .from(auctionRaStageQuestions)
          .where(inArray(auctionRaStageQuestions.auctionRaStageId, ids))
          .orderBy(asc(auctionRaStageQuestions.displayOrder))
      : [],
    ids.length
      ? db
          .selectDistinct({ stageId: auctionRaStageResponses.auctionRaStageId })
          .from(auctionRaStageResponses)
          .where(
            and(
              inArray(auctionRaStageResponses.auctionRaStageId, ids),
              inArray(auctionRaStageResponses.status, ["draft", "submitted"]),
            ),
          )
      : [],
    stageBidderCountsByStageId(auctionId, ids),
    fileTypeLimitsMasterService.getLimitsMap(),
  ]);

  const lockedStageIds = new Set(submittedRows.map((r) => r.stageId));

  const result = {} as AuctionRaStagesDto;
  for (const row of rows) {
    const counts = bidderCounts.get(row.id) ?? EMPTY_STAGE_BIDDER_COUNTS;
    const facts = { auctionStatus: ctx.auctionStatus, biddingStarted, ...counts };
    const enableBlock = stageToggleBlock(facts, true);
    const disableBlock = stageToggleBlock(facts, false);
    result[row.stageKey] = {
      key: row.stageKey,
      enabled: row.enabled,
      status: row.status,
      isLocked: lockedStageIds.has(row.id),
      startsAt: row.startsAt ?? null,
      endsAt: row.endsAt ?? null,
      publishedAt: row.publishedAt ?? null,
      closedAt: row.closedAt ?? null,
      questions: questionRows
        .filter((q) => q.auctionRaStageId === row.id)
        .map((q) => questionRowToDto(q, fileLimits)),
      lineItems: [],
      toggle: {
        canEnable: enableBlock == null,
        canDisable: disableBlock == null,
        // The reason that applies to the move this stage can actually make:
        // a stage that is on can only be turned off, and vice versa.
        blockedReason: row.enabled ? disableBlock : enableBlock,
        ...counts,
      },
    };
  }
  return result;
}

/** The highest-order stage key that is currently enabled, or null if none are. */
export function lastEnabledStageKey(
  rows: { stageKey: AuctionRaStageKey; enabled: boolean }[],
): AuctionRaStageKey | null {
  const enabled = new Set(rows.filter((r) => r.enabled).map((r) => r.stageKey));
  for (let i = AUCTION_RA_STAGE_KEYS.length - 1; i >= 0; i--) {
    const key = AUCTION_RA_STAGE_KEYS[i]!;
    if (enabled.has(key)) return key;
  }
  return null;
}

/** The next enabled stage after `key`, or null if `key` is the last enabled one. */
export function nextEnabledStageKey(
  rows: { stageKey: AuctionRaStageKey; enabled: boolean }[],
  key: AuctionRaStageKey,
): AuctionRaStageKey | null {
  const enabled = new Set(rows.filter((r) => r.enabled).map((r) => r.stageKey));
  const startIndex = AUCTION_RA_STAGE_KEYS.indexOf(key) + 1;
  for (let i = startIndex; i < AUCTION_RA_STAGE_KEYS.length; i++) {
    const next = AUCTION_RA_STAGE_KEYS[i]!;
    if (enabled.has(next)) return next;
  }
  return null;
}

/** The previous enabled stage before `key`, or null if `key` is the first enabled one. */
export function previousEnabledStageKey(
  rows: { stageKey: AuctionRaStageKey; enabled: boolean }[],
  key: AuctionRaStageKey,
): AuctionRaStageKey | null {
  const enabled = new Set(rows.filter((r) => r.enabled).map((r) => r.stageKey));
  const startIndex = AUCTION_RA_STAGE_KEYS.indexOf(key) - 1;
  for (let i = startIndex; i >= 0; i--) {
    const prev = AUCTION_RA_STAGE_KEYS[i]!;
    if (enabled.has(prev)) return prev;
  }
  return null;
}

/** The earliest enabled stage, or null if none are enabled. */
export function earliestEnabledStageKey(
  rows: { stageKey: AuctionRaStageKey; enabled: boolean }[],
): AuctionRaStageKey | null {
  for (const key of AUCTION_RA_STAGE_KEYS) {
    if (rows.some((r) => r.stageKey === key && r.enabled)) return key;
  }
  return null;
}

// There is deliberately no `earliestOpenStageKey` here: a plain invite enters
// at the first ENABLED stage and is refused when that stage has closed, rather
// than sliding bidders into the next open one behind the admin's back. The
// admin mirrors that distinction for its own copy, not for routing.
