import { sql } from "drizzle-orm";
import { db } from "../index.js";

/**
 * Create ONE published reverse auction whose RA sourcing stages are already in
 * the awkward state the stage rules exist for: RFI enabled and **closed**, RFP
 * enabled and open, RFQ configured but skipped.
 *
 * That is the shape you cannot reach by clicking — a first stage that has run
 * out while a later one is still open — and it is what the invite gate, the
 * reopen path and the enable/disable rules all turn on.
 *
 * Run: pnpm seed:ra-stage-auction
 *
 * Optional env overrides:
 *   CLIENT_ID     client to attach the auction to (default: first active client)
 *   BIDDER_LIMIT  how many bidders to leave invitable (default: 6)
 *
 * Everything lands in the reserved id band (see TEST_ID_BASE) so it is easy to
 * spot and remove: pnpm seed:ra-stage-auction:clean
 */

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

/** Same reserved band the other test seeds carve ids from. */
const TEST_ID_BASE = 1_900_000_000;

async function main() {
  const bidderLimit = num(process.env.BIDDER_LIMIT, 6);
  const clientIdOverride = process.env.CLIENT_ID ? num(process.env.CLIENT_ID, 0) : null;

  const summary = await db.transaction(async (tx) => {
    const clientRow = (
      await tx.execute<{ id: number; company_name: string }>(
        clientIdOverride
          ? sql`SELECT id, company_name FROM clients WHERE id = ${clientIdOverride} LIMIT 1`
          : sql`SELECT id, company_name FROM clients WHERE is_active = true ORDER BY id LIMIT 1`,
      )
    ).rows[0];
    if (!clientRow) throw new Error("No client found (set CLIENT_ID).");
    const clientId = clientRow.id;

    const staff = (
      await tx.execute<{ id: number }>(sql`
        SELECT id FROM users WHERE bidder_id IS NULL AND is_active = true ORDER BY id LIMIT 1
      `)
    ).rows[0];
    if (!staff) throw new Error("No staff user found for created_by.");
    const createdBy = staff.id;

    const bidderRows = (
      await tx.execute<{ bidder_id: number; company_name: string }>(sql`
        SELECT b.id AS bidder_id, b.company_name
        FROM bidders b
        WHERE b.is_active = true AND b.is_verified = true
        ORDER BY b.id
        LIMIT ${bidderLimit}
      `)
    ).rows;
    if (bidderRows.length < 2) {
      throw new Error("Need at least 2 active, verified bidders to invite.");
    }

    const nextId = async (table: string, col = "id") =>
      Number(
        (
          await tx.execute<{ n: number }>(
            sql`SELECT COALESCE(MAX(${sql.raw(col)}), ${TEST_ID_BASE}) + 1 AS n
                FROM ${sql.raw(table)} WHERE ${sql.raw(col)} >= ${TEST_ID_BASE}`,
          )
        ).rows[0]!.n,
      );
    const auctionId = await nextId("auctions", "auction_id");
    let lotId = await nextId("auction_lots");
    let stageId = await nextId("auction_ra_stages");

    // Bidding opens in 7 days, so every stage window below still has room to
    // finish before it — the invariant stage setup enforces — and the auction
    // is nowhere near "started", which would freeze the stage toggles.
    await tx.execute(sql`
      INSERT INTO auctions
        (auction_id, client_id, auction_number, auction_type, auction_date,
         published_at, status, is_active, is_no_bid_extension, no_bid_extension_count_max,
         is_start_bid_price_plus_increment, is_rank_based, created_at, created_by)
      VALUES
        (${auctionId}, ${clientId}, ${`RA-STAGES-${auctionId}`}, 'reverse',
         ((now() AT TIME ZONE 'Asia/Kolkata') + interval '7 days')::date,
         now(), 'published', true, false, 0, false, false, now(), ${createdBy})
    `);

    const uom = (
      await tx.execute<{ id: number }>(sql`
        SELECT id FROM uoms WHERE upper(replace(code, ' ', '')) IN ('MT','RSPMT','AEDPMT')
        ORDER BY id LIMIT 1
      `)
    ).rows[0];

    // RFQ quotes against real lots, so one active lot is what makes an RFQ
    // answerable at all.
    for (let i = 1; i <= 2; i++) {
      await tx.execute(sql`
        INSERT INTO auction_lots
          (id, client_id, auction_id, lot_number, quantity, start_bid_price, uom_id,
           bid_increment, display_order, starts_at, ends_at, status, is_approved,
           is_active, is_no_bid_extension, created_at, created_by)
        VALUES
          (${lotId}, ${clientId}, ${auctionId}, ${`Lot ${i}`}, 100, 1000,
           ${uom?.id ?? null}, 100, ${i},
           (((now() AT TIME ZONE 'Asia/Kolkata')::date + 7) + time '11:00') AT TIME ZONE 'Asia/Kolkata',
           (((now() AT TIME ZONE 'Asia/Kolkata')::date + 7) + time '12:00') AT TIME ZONE 'Asia/Kolkata',
           1, true, true, false, now(), ${createdBy})
      `);
      lotId++;
    }

    // RFI: ran and closed yesterday. RFP: open now. RFQ: configured but skipped,
    // so it is ready to be switched on — which the rules must refuse on a
    // published auction.
    const stages = [
      {
        key: "rfi",
        enabled: true,
        startsAt: sql`now() - interval '3 days'`,
        endsAt: sql`now() - interval '1 day'`,
      },
      {
        key: "rfp",
        enabled: true,
        startsAt: sql`now() - interval '1 hour'`,
        endsAt: sql`now() + interval '3 days'`,
      },
      {
        key: "rfq",
        enabled: false,
        startsAt: sql`now() + interval '3 days'`,
        endsAt: sql`now() + interval '5 days'`,
      },
    ] as const;

    const stageIdByKey: Record<string, number> = {};
    for (const s of stages) {
      await tx.execute(sql`
        INSERT INTO auction_ra_stages
          (id, auction_id, stage_key, enabled, status, starts_at, ends_at, created_at, created_by)
        VALUES
          (${stageId}, ${auctionId}, ${s.key}, ${s.enabled}, 'draft',
           ${s.startsAt}, ${s.endsAt}, now(), ${createdBy})
      `);
      stageIdByKey[s.key] = stageId;
      stageId++;
    }

    // RFI and RFP need a question each to count as configured; RFQ never does.
    for (const key of ["rfi", "rfp"] as const) {
      await tx.execute(sql`
        INSERT INTO auction_ra_stage_questions
          (auction_ra_stage_id, display_order, question_text, answer_type, weight, required)
        VALUES
          (${stageIdByKey[key]}, 0, ${`${key.toUpperCase()}: how many years in business?`},
           'short_text', 1, true)
      `);
    }

    return {
      auctionId,
      auctionNumber: `RA-STAGES-${auctionId}`,
      client: { id: clientId, name: clientRow.company_name },
      stageIdByKey,
      bidders: bidderRows,
    };
  });

  console.log("\n✅ Published reverse auction with RA stages created\n");
  console.log(`  Auction   #${summary.auctionId}  (${summary.auctionNumber})`);
  console.log(`  Client    #${summary.client.id}  ${summary.client.name}`);
  console.log(`  Stages    RFI enabled+closed · RFP enabled+open · RFQ configured but skipped`);
  console.log(`  Bidders   ${summary.bidders.length} invitable`);
  console.log(
    `\n  Statuses settle on the next lifecycle tick (≤30s) or on any stage save.`,
  );
  console.log(`  Admin: /auctions/${summary.auctionId} → Execution → RA Invite Bidders\n`);
  process.exit(0);
}

main().catch((e) => {
  console.error("Failed to seed RA stage auction:", e);
  process.exit(1);
});
