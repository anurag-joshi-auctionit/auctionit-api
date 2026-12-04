import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  dbExecute: [] as unknown[],
  txExecute: [] as unknown[],
  consolidated: "25000" as string | null,
  blocked: new Map<number, number>(),
  post: vi.fn(),
  release: vi.fn(),
}));

vi.mock("../db/index.js", () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [{ consolidatedEmd: h.consolidated }] }) }),
    }),
    execute: async () => h.dbExecute.shift() ?? { rows: [] },
  },
}));
vi.mock("./emd-transactions.service.js", () => ({
  emdTransactionsService: {
    run: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ execute: async () => h.txExecute.shift() ?? { rows: [] } }),
    lockBidders: vi.fn(),
    post: h.post,
  },
}));
vi.mock("./emd-blocks.service.js", () => ({
  emdBlocksService: {
    blockedOnAuction: async (_tx: unknown, bidderId: number) => h.blocked.get(bidderId) ?? 0,
    releaseFullBlock: h.release,
  },
}));

const { emdSettlementService } = await import("./emd-settlement.service.js");

const job = { id: 1, auction_id: 9, kind: "lot_withdrawn", lot_id: 5, attempts: 1, created_by: 3 };
const run = (j: typeof job = job) =>
  (emdSettlementService as unknown as { runWithdrawn(j: typeof job): Promise<void> }).runWithdrawn(j);

const ranges = {
  rows: [
    { emd_amount: "4000", display_order: 1, lot_display_order_from: "1", lot_display_order_to: "1" },
    { emd_amount: "5000", display_order: 2, lot_display_order_from: "2", lot_display_order_to: "2" },
  ],
};

beforeEach(() => {
  h.dbExecute = [];
  h.txExecute = [];
  h.blocked = new Map();
  h.consolidated = "25000";
  h.post.mockReset();
  h.release.mockReset();
});

describe("runWithdrawn", () => {
  it("lowers the block to the remaining lots' requirement", async () => {
    h.blocked.set(7, 9000);
    h.dbExecute = [ranges, { rows: [{ bidder_id: 7 }] }, { rows: [] }, { rows: [] }];
    h.txExecute = [{ rows: [{ lot_id: 11, display_order: "1" }] }, { rows: [] }];
    await run();
    expect(h.post).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ bidderId: 7, emdType: "release_lot_withdrawn", amount: 5000 }),
    );
    expect(h.release).not.toHaveBeenCalled();
  });

  it("never tops up an under-funded block", async () => {
    h.blocked.set(7, 1000);
    h.dbExecute = [ranges, { rows: [{ bidder_id: 7 }] }, { rows: [] }, { rows: [] }];
    h.txExecute = [{ rows: [{ lot_id: 11, display_order: "2" }] }, { rows: [] }];
    await run();
    expect(h.post).not.toHaveBeenCalled();
    expect(h.release).not.toHaveBeenCalled();
  });

  it("releases the whole block when no wallet lot remains", async () => {
    h.blocked.set(7, 9000);
    h.dbExecute = [ranges, { rows: [{ bidder_id: 7 }] }, { rows: [] }, { rows: [] }];
    h.txExecute = [{ rows: [] }, { rows: [] }];
    await run();
    expect(h.release).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ bidderId: 7, emdType: "release_lot_withdrawn" }),
    );
    expect(h.post).not.toHaveBeenCalled();
  });

  it("skips bidders with no block", async () => {
    h.dbExecute = [ranges, { rows: [{ bidder_id: 7 }] }, { rows: [] }, { rows: [] }];
    h.txExecute = [{ rows: [] }];
    await run();
    expect(h.release).not.toHaveBeenCalled();
    expect(h.post).not.toHaveBeenCalled();
  });

  it("lists every withdrawn lot of the bidder on a bulk job", async () => {
    h.blocked.set(7, 9000);
    h.dbExecute = [ranges, { rows: [{ bidder_id: 7 }] }, { rows: [] }, { rows: [] }];
    h.txExecute = [{ rows: [{ lot_id: 11, display_order: "1" }] }, { rows: [{ lot_id: 5 }, { lot_id: 6 }] }, { rows: [] }];
    await run({ ...job, lot_id: null as unknown as number });
    expect(h.post).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ blockLotIds: [5, 6] }),
    );
  });

  it("lists all pending withdrawn lots on a single-lot job and soft-detaches them", async () => {
    h.blocked.set(7, 9000);
    h.dbExecute = [ranges, { rows: [{ bidder_id: 7 }] }, { rows: [] }, { rows: [] }];
    h.txExecute = [{ rows: [{ lot_id: 11, display_order: "1" }] }, { rows: [{ lot_id: 5 }, { lot_id: 6 }] }, { rows: [] }];
    await run();
    expect(h.post).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ blockLotIds: [5, 6] }),
    );
  });
});
