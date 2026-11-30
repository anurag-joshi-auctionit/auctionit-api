import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuctionsValidationMessages } from "../messages/auctions/messages.js";
import { EmdValidationMessages } from "../messages/emd/messages.js";

/**
 * Covers `auctionsService.shortlistedEmdBlockPreview` — the gates it applies and
 * the lot set it prices against. `shortlistedBiddersInLastStage` is mocked, so
 * the stage/invitation join it owns is not exercised here; that join is pure SQL
 * and there is no DB-backed suite for this area.
 */
const {
  shortlistedBiddersInLastStageMock,
  blockedBidderIdsForClientMock,
  pgGetAuctionClientIdMock,
  pgBidderEmdWalletsMock,
  pgActiveMappedLotsTxMock,
  pgHeldCoveredLotIdsMock,
  pgListLotsMock,
  pgEmdRangesMock,
  pgGetAuctionStatusMock,
  pgAuctionStatsMock,
  pgLoadWithdrawnDisplayOrderKeysMock,
  auctionRow,
  alreadyBlocked,
} = vi.hoisted(() => ({
  auctionRow: { consolidatedEmd: null as number | null },
  alreadyBlocked: { amount: 0 },
  shortlistedBiddersInLastStageMock: vi.fn(),
  blockedBidderIdsForClientMock: vi.fn(),
  pgGetAuctionClientIdMock: vi.fn(),
  pgBidderEmdWalletsMock: vi.fn(),
  pgActiveMappedLotsTxMock: vi.fn(),
  pgHeldCoveredLotIdsMock: vi.fn(),
  pgListLotsMock: vi.fn(),
  pgEmdRangesMock: vi.fn(),
  pgGetAuctionStatusMock: vi.fn(),
  pgAuctionStatsMock: vi.fn(),
  pgLoadWithdrawnDisplayOrderKeysMock: vi.fn(),
}));

vi.mock("./auction-ra-stages/shortlisted-for-attach.js", () => ({
  shortlistedBiddersInLastStage: (...args: unknown[]) =>
    shortlistedBiddersInLastStageMock(...args),
}));

vi.mock("../lib/bidders/blocked-for-client.js", () => ({
  blockedBidderIdsForClient: (...args: unknown[]) =>
    blockedBidderIdsForClientMock(...args),
}));

vi.mock("./auctions-pg.service.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./auctions-pg.service.js")>();
  return {
    ...actual,
    pgGetAuctionClientId: (...args: unknown[]) =>
      pgGetAuctionClientIdMock(...args),
    pgBidderEmdWallets: (...args: unknown[]) => pgBidderEmdWalletsMock(...args),
    pgActiveMappedLotsTx: (...args: unknown[]) =>
      pgActiveMappedLotsTxMock(...args),
    pgHeldCoveredLotIds: (...args: unknown[]) =>
      pgHeldCoveredLotIdsMock(...args),
    pgListLots: (...args: unknown[]) => pgListLotsMock(...args),
    pgEmdRanges: (...args: unknown[]) => pgEmdRangesMock(...args),
    pgGetAuctionStatus: (...args: unknown[]) => pgGetAuctionStatusMock(...args),
    pgAuctionStats: (...args: unknown[]) => pgAuctionStatsMock(...args),
    pgLoadWithdrawnDisplayOrderKeys: (...args: unknown[]) =>
      pgLoadWithdrawnDisplayOrderKeysMock(...args),
  };
});

vi.mock("../db/index.js", () => ({
  db: {
    select: vi.fn(() => {
      const chain: Record<string, unknown> = {};
      chain.from = vi.fn(() => chain);
      chain.where = vi.fn(() => chain);
      chain.limit = vi.fn(async () => [
        {
          auctionId: 1,
          consolidatedEmd: auctionRow.consolidatedEmd,
          status: "published",
        },
      ]);
      return chain;
    }),
    // Serves EmdBlocksService.alreadyBlockedForBidders: the blocked-balance
    // read, and the block-status lookup that follows it (status is absent
    // here, which the service already coalesces to null).
    execute: vi.fn(async () => ({
      rows:
        alreadyBlocked.amount > 0
          ? [
              { bidder_id: SHORTLISTED_A, blocked: String(alreadyBlocked.amount) },
              { bidder_id: SHORTLISTED_B, blocked: String(alreadyBlocked.amount) },
            ]
          : [],
    })),
  },
}));

const { auctionsService } = await import("./auctions.service.js");

const AUCTION_ID = 42;
const CLIENT_ID = 7;
const SHORTLISTED_A = 100;
const SHORTLISTED_B = 101;

/** Lots 1 and 2 are covered by an EMD range at 500 each; lot 3 is not. */
function stubPublishedAuctionWithEmd() {
  pgGetAuctionStatusMock.mockResolvedValue("published");
  pgAuctionStatsMock.mockResolvedValue({ lotEmdSet: true, biddersMapped: false });
  pgGetAuctionClientIdMock.mockResolvedValue(CLIENT_ID);
  pgListLotsMock.mockResolvedValue([
    { lotId: 11, displayOrder: 1, lotNumber: "L1", status: "active" },
    { lotId: 12, displayOrder: 2, lotNumber: "L2", status: "active" },
    { lotId: 13, displayOrder: 3, lotNumber: "L3", status: "active" },
  ]);
  pgEmdRangesMock.mockResolvedValue([
    {
      lotEmdId: 1,
      lotDisplayOrderFrom: 1,
      lotDisplayOrderTo: 2,
      emd: 500,
      displayOrder: 1,
    },
  ]);
  pgBidderEmdWalletsMock.mockResolvedValue([
    {
      bidderId: SHORTLISTED_A,
      companyName: "Acme Metals",
      emdAvailable: 10_000,
      isVerified: true,
    },
    {
      bidderId: SHORTLISTED_B,
      companyName: "Bharat Scrap",
      emdAvailable: 10_000,
      isVerified: true,
    },
  ]);
}

function stubClosedStageWithBoth() {
  shortlistedBiddersInLastStageMock.mockResolvedValue({
    stageKey: "rfq",
    stageStatus: "closed",
    bidders: [
      { bidderId: SHORTLISTED_A, companyName: "Acme Metals" },
      { bidderId: SHORTLISTED_B, companyName: "Bharat Scrap" },
    ],
  });
}

describe("Block EMD for the final stage's shortlist", () => {
  beforeEach(() => {
    shortlistedBiddersInLastStageMock.mockReset();
    blockedBidderIdsForClientMock.mockReset().mockResolvedValue(new Set());
    pgGetAuctionClientIdMock.mockReset();
    pgBidderEmdWalletsMock.mockReset();
    pgActiveMappedLotsTxMock.mockReset().mockResolvedValue([]);
    pgHeldCoveredLotIdsMock.mockReset().mockResolvedValue(new Set());
    pgListLotsMock.mockReset();
    pgEmdRangesMock.mockReset();
    pgGetAuctionStatusMock.mockReset();
    pgAuctionStatsMock.mockReset();
    pgLoadWithdrawnDisplayOrderKeysMock.mockReset().mockResolvedValue(new Set());
    auctionRow.consolidatedEmd = null;
    alreadyBlocked.amount = 0;
    stubPublishedAuctionWithEmd();
  });

  it("refuses an auction with no sourcing stage enabled", async () => {
    shortlistedBiddersInLastStageMock.mockResolvedValue(null);

    await expect(
      auctionsService.shortlistedEmdBlockPreview(AUCTION_ID),
    ).rejects.toThrow(AuctionsValidationMessages.SHORTLIST_NO_ENABLED_STAGE);
  });

  it("refuses while the last enabled stage is still open, naming the stage", async () => {
    shortlistedBiddersInLastStageMock.mockResolvedValue({
      stageKey: "rfq",
      stageStatus: "published",
      bidders: [{ bidderId: SHORTLISTED_A, companyName: "Acme Metals" }],
    });

    await expect(
      auctionsService.shortlistedEmdBlockPreview(AUCTION_ID),
    ).rejects.toThrow(
      AuctionsValidationMessages.SHORTLIST_STAGE_NOT_CLOSED("RFQ"),
    );
  });

  it("refuses when no active lot falls inside an EMD range", async () => {
    stubClosedStageWithBoth();
    pgEmdRangesMock.mockResolvedValue([]);

    await expect(
      auctionsService.shortlistedEmdBlockPreview(AUCTION_ID),
    ).rejects.toThrow(AuctionsValidationMessages.SHORTLIST_NO_BLOCKABLE_LOTS);
  });

  it("returns an empty preview, not an error, when nobody is shortlisted yet", async () => {
    shortlistedBiddersInLastStageMock.mockResolvedValue({
      stageKey: "rfq",
      stageStatus: "closed",
      bidders: [],
    });

    const result = await auctionsService.shortlistedEmdBlockPreview(AUCTION_ID);

    expect(result.stageKey).toBe("rfq");
    expect(result.rows).toEqual([]);
    // The lot set is still reported, so the dialog can say what it would block against.
    expect(result.lotIds).toEqual([11, 12]);
    expect(pgBidderEmdWalletsMock).not.toHaveBeenCalled();
  });

  it("prices one row per shortlisted bidder against every range-covered lot", async () => {
    stubClosedStageWithBoth();

    const result = await auctionsService.shortlistedEmdBlockPreview(AUCTION_ID);

    expect(result.stageKey).toBe("rfq");
    // Lot 13 sits outside every EMD range, so it is excluded rather than
    // failing the row the way submit would.
    expect(result.lotIds).toEqual([11, 12]);
    expect(result.rows).toHaveLength(2);
    expect(result.rows.map((r) => r.bidderId)).toEqual([
      SHORTLISTED_A,
      SHORTLISTED_B,
    ]);
    for (const row of result.rows) {
      expect(row.lotIds).toEqual([11, 12]);
      // One range covers both lots, and a range's EMD is charged once per
      // range the bidder touches — not once per lot.
      expect(row.emdRequired).toBe(500);
      expect(row.error).toBeNull();
    }
  });

  it("flags a bidder whose wallet cannot cover the block, so the row cannot attach", async () => {
    stubClosedStageWithBoth();
    pgBidderEmdWalletsMock.mockResolvedValue([
      {
        bidderId: SHORTLISTED_A,
        companyName: "Acme Metals",
        emdAvailable: 10_000,
        isVerified: true,
      },
      {
        bidderId: SHORTLISTED_B,
        companyName: "Bharat Scrap",
        emdAvailable: 0,
        isVerified: true,
      },
    ]);

    const result = await auctionsService.shortlistedEmdBlockPreview(AUCTION_ID);

    expect(result.rows[0]!.error).toBeNull();
    expect(result.rows[1]!.error).toBe(
      EmdValidationMessages.BLOCK_INSUFFICIENT(0, 500),
    );
  });

  it("counts the block being superseded as available, so a re-run is not a shortfall", async () => {
    stubClosedStageWithBoth();
    // Wallet is spent down to 0 because the whole 500 is already blocked here;
    // re-blocking the same amount must not read as unaffordable.
    pgBidderEmdWalletsMock.mockResolvedValue([
      {
        bidderId: SHORTLISTED_A,
        companyName: "Acme Metals",
        emdAvailable: 0,
        isVerified: true,
      },
    ]);
    alreadyBlocked.amount = 500;

    const result = await auctionsService.shortlistedEmdBlockPreview(AUCTION_ID);

    expect(result.rows[0]!.alreadyBlocked).toBe(500);
    expect(result.rows[0]!.error).toBeNull();
  });

  it("carries a per-row attach error through instead of failing the call", async () => {
    stubClosedStageWithBoth();
    blockedBidderIdsForClientMock.mockResolvedValue(new Set([SHORTLISTED_B]));

    const result = await auctionsService.shortlistedEmdBlockPreview(AUCTION_ID);

    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]!.error).toBeNull();
    expect(result.rows[1]!.error).toBe(
      AuctionsValidationMessages.BIDDER_BLOCKED_FOR_CLIENT_ATTACH,
    );
  });

  it("requires EMD to be configured before previewing", async () => {
    stubClosedStageWithBoth();
    pgAuctionStatsMock.mockResolvedValue({
      lotEmdSet: false,
      biddersMapped: false,
    });

    await expect(
      auctionsService.shortlistedEmdBlockPreview(AUCTION_ID),
    ).rejects.toThrow(AuctionsValidationMessages.EMD_REQUIRED_BEFORE_ATTACH);
  });
});
