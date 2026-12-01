import { describe, expect, it, vi } from "vitest";
import { AuctionsValidationMessages } from "../messages/auctions/messages.js";
import { changeSetOf } from "../lib/field-changes.js";
import type { AuctionPatchField } from "../lib/auctions/patch-changes.js";

vi.mock("../db/index.js", () => ({ db: {} }));

const { assertAuctionSettingsFieldsEditable } = await import(
  "./auctions.service.js"
);

const changes = (...fields: AuctionPatchField[]) => changeSetOf(fields);

describe("assertAuctionSettingsFieldsEditable", () => {
  it("accepts a full-body resend on a closed auction when nothing changed", () => {
    // The settings sheet posts every field it renders. Gating on presence meant
    // a closed auction could never be saved, even with nothing edited.
    expect(() =>
      assertAuctionSettingsFieldsEditable("closed", changes()),
    ).not.toThrow();
  });

  it("refuses a real settings change on a closed auction", () => {
    expect(() =>
      assertAuctionSettingsFieldsEditable("closed", changes("isRankBased")),
    ).toThrow(AuctionsValidationMessages.AUCTION_SETTINGS_EDIT_REQUIRES_NOT_CLOSED);
  });

  it("allows an auctionDate change on a closed auction, which republishes it", () => {
    expect(() =>
      assertAuctionSettingsFieldsEditable("closed", changes("auctionDate")),
    ).not.toThrow();
  });

  it("allows a sealed-bid change through, which has its own lock", () => {
    expect(() =>
      assertAuctionSettingsFieldsEditable("closed", changes("sealedBidEndTime")),
    ).not.toThrow();
  });

  it("does not gate anything on an open auction", () => {
    expect(() =>
      assertAuctionSettingsFieldsEditable("published", changes("auctionType")),
    ).not.toThrow();
  });
});
