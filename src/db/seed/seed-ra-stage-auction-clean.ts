import { sql } from "drizzle-orm";
import { db } from "../index.js";

/**
 * Remove everything `seed-ra-stage-auction.ts` created.
 *
 * Scoped to RA-STAGES-* auctions inside the reserved test id band, so it can
 * never touch real data however often it is run.
 *
 * Run: pnpm seed:ra-stage-auction:clean
 */

const TEST_ID_BASE = 1_900_000_000;

async function main() {
  const removed = await db.transaction(async (tx) => {
    const auctionIds = (
      await tx.execute<{ auction_id: number }>(sql`
        SELECT auction_id FROM auctions
        WHERE auction_id >= ${TEST_ID_BASE} AND auction_number LIKE 'RA-STAGES-%'
      `)
    ).rows.map((r) => r.auction_id);
    if (auctionIds.length === 0) return { auctions: 0 };

    const ids = sql.join(
      auctionIds.map((id) => sql`${id}`),
      sql`, `,
    );

    // Children first — answers hang off responses, responses off stages.
    await tx.execute(sql`
      DELETE FROM auction_ra_stage_responses
      WHERE auction_ra_stage_id IN (
        SELECT id FROM auction_ra_stages WHERE auction_id IN (${ids})
      )
    `);
    await tx.execute(sql`
      DELETE FROM auction_ra_stage_questions
      WHERE auction_ra_stage_id IN (
        SELECT id FROM auction_ra_stages WHERE auction_id IN (${ids})
      )
    `);
    await tx.execute(sql`DELETE FROM auction_ra_stage_invited_bidders WHERE auction_id IN (${ids})`);
    await tx.execute(sql`DELETE FROM auction_ra_stages WHERE auction_id IN (${ids})`);
    await tx.execute(sql`DELETE FROM auction_lot_bidder_maps WHERE auction_id IN (${ids})`);
    await tx.execute(sql`DELETE FROM auction_lots WHERE auction_id IN (${ids})`);
    await tx.execute(sql`DELETE FROM auctions WHERE auction_id IN (${ids})`);

    return { auctions: auctionIds.length, auctionIds };
  });

  console.log(
    removed.auctions === 0
      ? "\nNothing to clean — no seeded RA-STAGES-* auctions found.\n"
      : `\n🧹 Removed ${removed.auctions} seeded auction(s): ${removed.auctionIds?.join(", ")}\n`,
  );
  process.exit(0);
}

main().catch((e) => {
  console.error("Failed to clean RA stage auction:", e);
  process.exit(1);
});
