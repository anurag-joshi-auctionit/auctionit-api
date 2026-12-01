import { and, count, eq, inArray, isNotNull } from "drizzle-orm";
import { db } from "../../db/index.js";
import { auctionLots } from "../../db/schema/auction-lots.js";
import { auctionRaStageQuestions, auctionRaStages } from "../../db/schema/auction-ra-stages.js";
import type { AuctionRaStageKey } from "../../db/schema/question-templates.js";
import { users } from "../../db/schema/users.js";
import { stageEntryStatusBlock } from "../../lib/auction-ra-stages/stage-entry-gate.js";
import { AuctionRaStageValidationError } from "./errors.js";

export const STAGE_LABEL: Record<AuctionRaStageKey, string> = {
  rfi: "RFI",
  rfp: "RFP",
  rfq: "RFQ",
};

export type StageEntryMessages = {
  notEnabled: string;
  closed: string;
  notPublished: string;
  notConfigured: string;
};

/**
 * The readiness rules a stage must satisfy before any bidder may be placed into
 * it — whether by a manual invite or by carrying shortlisted bidders forward
 * from the previous stage. Both callers share one copy so the two paths can
 * never drift apart; only the error wording differs, hence `messages`.
 *
 * The `enabled`/`status`/window rules live in `stageEntryStatusBlock`, which is
 * pure and unit-tested; what stays here is the part that needs the database.
 * Keeping the skipped-stage check in the shared gate is deliberate — it used to
 * sit in the carry-forward path alone, so an explicit invite could still aim at
 * a stage the admin had switched off.
 */
export async function assertStageReadyForEntry(
  stage: typeof auctionRaStages.$inferSelect,
  auctionId: number,
  messages: StageEntryMessages,
): Promise<void> {
  const block = stageEntryStatusBlock(stage);
  if (block) {
    throw new AuctionRaStageValidationError(messages[block]);
  }

  if (stage.stageKey === "rfq") {
    // RFQ has no question set — bidders quote against lots, so lots are what
    // make the stage answerable.
    const [lots] = await db
      .select({ lotCount: count() })
      .from(auctionLots)
      .where(and(eq(auctionLots.auctionId, auctionId), eq(auctionLots.isActive, true)));
    if ((lots?.lotCount ?? 0) === 0) {
      throw new AuctionRaStageValidationError(messages.notConfigured);
    }
    return;
  }

  const [questions] = await db
    .select({ questionCount: count() })
    .from(auctionRaStageQuestions)
    .where(eq(auctionRaStageQuestions.auctionRaStageId, stage.id));
  if ((questions?.questionCount ?? 0) === 0) {
    throw new AuctionRaStageValidationError(messages.notConfigured);
  }
}

/**
 * Login emails for the given bidders. A bidder with no user email simply has no
 * entry — every caller treats that as "skip the mail", never as an error.
 */
export async function bidderEmailsByBidderId(
  bidderIds: number[],
): Promise<Map<number, string>> {
  if (bidderIds.length === 0) return new Map();
  const rows = await db
    .select({ bidderId: users.bidderId, email: users.emailId })
    .from(users)
    .where(and(inArray(users.bidderId, bidderIds), isNotNull(users.emailId)));
  return new Map(
    rows.filter((r) => r.bidderId != null).map((r) => [r.bidderId as number, r.email!]),
  );
}
