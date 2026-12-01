import { describe, expect, it, vi } from "vitest";
import { AuctionsValidationMessages } from "../messages/auctions/messages.js";

vi.mock("../db/index.js", () => ({ db: {} }));

const { assertPublishedAtWindow } = await import("./auctions.service.js");

const auctionDate = "2099-01-01T00:00:00.000Z";
const now = new Date("2098-12-01T00:00:00.000Z");

describe("assertPublishedAtWindow", () => {
  it("accepts a publishedAt in the past", () => {
    // A publish time is a schedule, not a deadline: once 11:00 passes the
    // auction still carries 11:00, and requiring a future value made every
    // later edit impossible for a reason the admin could not act on.
    const past = new Date(now.getTime() - 60_000).toISOString();
    expect(() => assertPublishedAtWindow(past, auctionDate)).not.toThrow();
    expect(() =>
      assertPublishedAtWindow(now.toISOString(), auctionDate),
    ).not.toThrow();
  });

  it("rejects publishedAt after the auction's calendar day", () => {
    // This instant's IST calendar day (Dec 1) is after the auction (Nov 20).
    const future = new Date(now.getTime() + 1000).toISOString();
    expect(() =>
      assertPublishedAtWindow(future, "2098-11-20T00:00:00.000Z"),
    ).toThrow(
      AuctionsValidationMessages.PUBLISHED_AT_MUST_BE_ON_OR_BEFORE_AUCTION_DATE,
    );
  });

  it("accepts a publishedAt on or before the auction date", () => {
    const future = new Date(now.getTime() + 1000).toISOString();
    expect(() => assertPublishedAtWindow(future, auctionDate)).not.toThrow();
    expect(() =>
      assertPublishedAtWindow(auctionDate, auctionDate),
    ).not.toThrow();
  });
});
