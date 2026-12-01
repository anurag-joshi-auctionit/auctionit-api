import { describe, expect, it } from "vitest";
import {
  AUCTION_SETTINGS_GATED_FIELDS,
  detectAuctionPatchChanges,
  type AuctionPatchRow,
} from "./patch-changes.js";

/** A published auction as Postgres hands it back. */
const row: AuctionPatchRow = {
  auctionNumber: "AALGL/e-Sales/2025-26/FA_3",
  auctionType: "reverse",
  consolidatedEmdAmount: "1000.00",
  auctionDate: "2026-12-01 00:00:00+00",
  publishedAt: "2026-12-01 05:08:00+00",
  noBidExtensionInterval: null,
  noBidExtensionCountMax: null,
  isNoBidExtension: null,
  isStartBidPricePlusIncrement: true,
  isSealedBid: false,
  sealedBidDate: null,
  sealedBidStartTime: null,
  sealedBidEndTime: null,
  ipAddressRestrictionEnabled: null,
  isRankBased: false,
};

/** Exactly what the settings sheet sends today, with nothing edited. */
const pristineBody = {
  auctionNumber: "AALGL/e-Sales/2025-26/FA_3",
  auctionType: "reverse" as const,
  auctionDate: "2026-11-30T18:30:00.000Z",
  publishedAt: "2026-12-01T05:08:00.000Z",
  isSealedBid: false,
  sealedBidDate: null,
  sealedBidStartTime: null,
  sealedBidEndTime: null,
  isStartBidPricePlusIncrement: true,
  ipAddressRestrictionEnabled: false,
  isRankBased: false,
  isNoBidExtension: false,
  noBidExtensionInterval: 0,
  noBidExtensionCountMax: 0,
};

describe("detectAuctionPatchChanges", () => {
  it("reports no change for a full-body resend of an untouched form", () => {
    const changed = detectAuctionPatchChanges(row, pristineBody);
    expect(changed.fields).toEqual([]);
  });

  it("reports only publishedAt when only Published At was edited", () => {
    // The reported bug: this used to also report auctionDate, which refused the
    // save with "Auction date can only be changed when no lot has bids".
    const changed = detectAuctionPatchChanges(row, {
      ...pristineBody,
      publishedAt: "2026-12-01T06:40:00.000Z",
    });
    expect(changed.fields).toEqual(["publishedAt"]);
  });

  it("still reports auctionDate when the day really moves", () => {
    const changed = detectAuctionPatchChanges(row, {
      ...pristineBody,
      auctionDate: "2026-12-02T18:30:00.000Z",
    });
    expect(changed.has("auctionDate")).toBe(true);
  });

  it("reports auctionType when switching forward to reverse", () => {
    const changed = detectAuctionPatchChanges(
      { ...row, auctionType: "forward" },
      pristineBody,
    );
    expect(changed.fields).toEqual(["auctionType"]);
  });

  it("reads a null no-bid column and a zero form value as unchanged", () => {
    const changed = detectAuctionPatchChanges(row, pristineBody);
    expect(changed.any(["noBidExtensionInterval", "noBidExtensionCountMax"])).toBe(
      false,
    );
  });

  it("reports the no-bid fields once they are actually set", () => {
    const changed = detectAuctionPatchChanges(row, {
      ...pristineBody,
      isNoBidExtension: true,
      noBidExtensionInterval: 120,
      noBidExtensionCountMax: 2,
    });
    expect(changed.fields.sort()).toEqual(
      ["isNoBidExtension", "noBidExtensionCountMax", "noBidExtensionInterval"].sort(),
    );
  });

  it("reads an equal consolidated EMD across numeric text and number", () => {
    const changed = detectAuctionPatchChanges(row, {
      ...pristineBody,
      consolidatedEmdAmount: 1000,
    });
    expect(changed.has("consolidatedEmdAmount")).toBe(false);
  });
});

describe("AUCTION_SETTINGS_GATED_FIELDS", () => {
  it("excludes auctionDate so a closed auction can still be rescheduled", () => {
    // Rescheduling a closed, bid-free auction republishes it. Adding
    // auctionDate here would make that path unreachable.
    expect(AUCTION_SETTINGS_GATED_FIELDS).not.toContain("auctionDate");
  });

  it("excludes the sealed-bid quartet, which has its own windowLocked gate", () => {
    for (const field of [
      "isSealedBid",
      "sealedBidDate",
      "sealedBidStartTime",
      "sealedBidEndTime",
    ]) {
      expect(AUCTION_SETTINGS_GATED_FIELDS).not.toContain(field);
    }
  });
});
