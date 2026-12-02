import { beforeEach, describe, expect, it, vi } from "vitest";

const rowsRef: { rows: { startBidPrice: string | null; bidLimit: string | null }[] } =
  { rows: [] };

vi.mock("../db/index.js", () => {
  const chain: Record<string, unknown> = {};
  chain.from = () => chain;
  chain.where = async () => rowsRef.rows;
  return { db: { select: () => chain } };
});

import { pgAuctionHasLotsViolatingBidLimitRule } from "./auctions-pg.service.js";

describe("pgAuctionHasLotsViolatingBidLimitRule", () => {
  beforeEach(() => {
    rowsRef.rows = [];
  });

  it("is false when the auction has no lots", async () => {
    expect(await pgAuctionHasLotsViolatingBidLimitRule(1, "reverse")).toBe(false);
  });

  it("flags forward-valid lots (limit > SBP) when switching to reverse", async () => {
    rowsRef.rows = [{ startBidPrice: "100.00", bidLimit: "150.00" }];
    expect(await pgAuctionHasLotsViolatingBidLimitRule(1, "reverse")).toBe(true);
    expect(await pgAuctionHasLotsViolatingBidLimitRule(1, "forward")).toBe(false);
  });

  it("flags reverse-valid lots (limit < SBP) when switching to forward", async () => {
    rowsRef.rows = [{ startBidPrice: "100.00", bidLimit: "50.00" }];
    expect(await pgAuctionHasLotsViolatingBidLimitRule(1, "forward")).toBe(true);
    expect(await pgAuctionHasLotsViolatingBidLimitRule(1, "reverse")).toBe(false);
  });

  it("rejects equal SBP and limit for either type", async () => {
    rowsRef.rows = [{ startBidPrice: "100.00", bidLimit: "100.00" }];
    expect(await pgAuctionHasLotsViolatingBidLimitRule(1, "forward")).toBe(true);
    expect(await pgAuctionHasLotsViolatingBidLimitRule(1, "reverse")).toBe(true);
  });

  it("ignores lots missing SBP or limit", async () => {
    rowsRef.rows = [{ startBidPrice: null, bidLimit: null }];
    expect(await pgAuctionHasLotsViolatingBidLimitRule(1, "reverse")).toBe(false);
  });
});
