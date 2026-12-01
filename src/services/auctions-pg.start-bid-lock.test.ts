import { describe, expect, it, vi } from "vitest";

vi.mock("../db/index.js", () => ({ db: {} }));

import {
  pgLotsWithBids,
  pgLotsWithLockedStartBidPrice,
} from "./auctions-pg.service.js";

type Exec = Parameters<typeof pgLotsWithBids>[1];

/** Executor stub: `execute` answers the bid query, `select` the stored SBPs. */
function executor(opts: {
  withBids: number[];
  stored?: { id: number; startBidPrice: string }[];
}) {
  const execute = vi.fn(async () => ({
    rows: opts.withBids.map((id) => ({ id })),
  }));
  const chain: Record<string, unknown> = {};
  chain.from = () => chain;
  chain.where = async () => opts.stored ?? [];
  const select = vi.fn(() => chain);
  return { exec: { execute, select } as unknown as Exec, execute, select };
}

describe("pgLotsWithBids", () => {
  it("returns the lots the bid query reports", async () => {
    const { exec } = executor({ withBids: [2] });
    expect([...(await pgLotsWithBids([1, 2, 3], exec))]).toEqual([2]);
  });

  it("does not query for an empty id list", async () => {
    const { exec, execute } = executor({ withBids: [] });
    expect((await pgLotsWithBids([], exec)).size).toBe(0);
    expect(execute).not.toHaveBeenCalled();
  });

  it("locks the requested rows first when asked, then checks bids", async () => {
    const { exec, execute } = executor({ withBids: [] });
    await pgLotsWithBids([1, 2], exec, { forUpdate: true });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("does not lock without forUpdate", async () => {
    const { exec, execute } = executor({ withBids: [] });
    await pgLotsWithBids([1], exec);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe("pgLotsWithLockedStartBidPrice", () => {
  const rows = [
    { lotId: 1, startBidPrice: 100 },
    { lotId: 2, startBidPrice: 250 },
    { lotId: 3, startBidPrice: 300 },
  ];

  it("flags only lots with bids whose SBP would change", async () => {
    const { exec } = executor({
      withBids: [1, 2],
      stored: [
        { id: 1, startBidPrice: "100.00" }, // unchanged -> fine
        { id: 2, startBidPrice: "200.00" }, // changed with bids -> locked
      ],
    });
    const locked = await pgLotsWithLockedStartBidPrice(9, rows, exec);
    expect([...locked]).toEqual([2]);
  });

  it("allows any SBP change on lots without bids", async () => {
    const { exec, select } = executor({ withBids: [] });
    expect((await pgLotsWithLockedStartBidPrice(9, rows, exec)).size).toBe(0);
    expect(select).not.toHaveBeenCalled();
  });

  it("returns empty for no rows", async () => {
    const { exec } = executor({ withBids: [1] });
    expect((await pgLotsWithLockedStartBidPrice(9, [], exec)).size).toBe(0);
  });
});
