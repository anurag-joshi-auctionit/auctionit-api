import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock("../db/index.js", () => ({
  db: { execute: async () => ({ rows: h.rows }) },
}));

const { resolveAuctionVisibility, invalidateBidderVisibility } = await import("./visibility.js");

beforeEach(() => {
  h.rows = [];
  invalidateBidderVisibility(5);
});

describe("resolveAuctionVisibility", () => {
  it("hides open lots whose map is soft-detached but keeps the bidder registered", async () => {
    h.rows = [
      { lot_id: 1, hidden: true },
      { lot_id: 2, hidden: false },
    ];
    const v = await resolveAuctionVisibility(1, 5);
    expect([...(v?.lotIds ?? [])]).toEqual([2]);
  });

  it("stays registered with no visible lots when every map is hidden", async () => {
    h.rows = [{ lot_id: 1, hidden: true }];
    const v = await resolveAuctionVisibility(1, 5);
    expect(v?.lotIds?.size).toBe(0);
  });

  it("returns null when the bidder has no maps", async () => {
    expect(await resolveAuctionVisibility(1, 5)).toBeNull();
  });
});
