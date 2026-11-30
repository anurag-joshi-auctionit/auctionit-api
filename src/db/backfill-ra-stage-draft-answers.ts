/**
 * One-time backfill: move answers and lot quotes belonging to unsubmitted RA
 * stage responses out of the live tables and into the draft tables.
 *
 * Before the draft/submitted split, a bidder's saved-but-unsubmitted answers
 * were written to `auction_ra_stage_answers` / `auction_ra_stage_lot_quotes`.
 * The read paths now look in the draft tables for anything not submitted, so
 * without this move those in-flight drafts would appear empty to both the
 * bidder and the admin.
 *
 * R2 objects are deliberately left where they are: `file_refs.s3_key` is an
 * absolute key, so existing files keep resolving from the live prefix. Only
 * newly drafted files use the `…/draft/` prefix.
 *
 * Run:  pnpm db:backfill-ra-stage-drafts
 *       APPLY=1 pnpm db:backfill-ra-stage-drafts
 */
import { eq, inArray } from "drizzle-orm";
import { db } from "./index.js";
import {
  auctionRaStageAnswers,
  auctionRaStageAnswersDraft,
  auctionRaStageLotQuotes,
  auctionRaStageLotQuotesDraft,
  auctionRaStageResponses,
} from "./schema/auction-ra-stage-responses.js";

const APPLY = process.env.APPLY === "1" || process.env.APPLY === "true";

async function main() {
  console.log("\n  RA stage draft answers backfill\n");

  const draftResponses = await db
    .select({ id: auctionRaStageResponses.id, bidderId: auctionRaStageResponses.bidderId })
    .from(auctionRaStageResponses)
    .where(eq(auctionRaStageResponses.status, "draft"));

  if (draftResponses.length === 0) {
    console.log("  No draft responses found. Nothing to do.\n");
    return;
  }

  const responseIds = draftResponses.map((r) => r.id);

  const [answerRows, quoteRows] = await Promise.all([
    db.select().from(auctionRaStageAnswers).where(inArray(auctionRaStageAnswers.responseId, responseIds)),
    db.select().from(auctionRaStageLotQuotes).where(inArray(auctionRaStageLotQuotes.responseId, responseIds)),
  ]);

  console.log(`  Draft responses:        ${draftResponses.length}`);
  console.log(`  Answers to move:        ${answerRows.length}`);
  console.log(`  Lot quotes to move:     ${quoteRows.length}`);

  if (answerRows.length === 0 && quoteRows.length === 0) {
    console.log("\n  Live tables hold nothing for these responses. Nothing to do.\n");
    return;
  }

  if (!APPLY) {
    console.log("\n  DRY_RUN — no changes written. Re-run with APPLY=1 to write.\n");
    return;
  }

  await db.transaction(async (tx) => {
    if (answerRows.length > 0) {
      await tx
        .insert(auctionRaStageAnswersDraft)
        .values(
          answerRows.map((row) => ({
            responseId: row.responseId,
            stageQuestionId: row.stageQuestionId,
            valueText: row.valueText,
            valueChoices: row.valueChoices,
            fileRefs: row.fileRefs,
          })),
        )
        .onConflictDoNothing();
      await tx
        .delete(auctionRaStageAnswers)
        .where(inArray(auctionRaStageAnswers.responseId, responseIds));
    }

    if (quoteRows.length > 0) {
      await tx
        .insert(auctionRaStageLotQuotesDraft)
        .values(
          quoteRows.map((row) => ({
            responseId: row.responseId,
            lotId: row.lotId,
            amount: row.amount,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          })),
        )
        .onConflictDoNothing();
      await tx
        .delete(auctionRaStageLotQuotes)
        .where(inArray(auctionRaStageLotQuotes.responseId, responseIds));
    }
  });

  console.log("\n  Done. Draft answers now live in the draft tables.\n");
}

main().catch((e) => {
  console.error("Backfill failed:", e);
  process.exit(1);
});
