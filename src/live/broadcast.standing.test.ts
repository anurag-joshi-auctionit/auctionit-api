import { describe, expect, it } from "vitest";
import { participantStanding } from "./participant-standing.js";

describe("participantStanding", () => {
  it("returns none when the lot has no winner (only/winning bid removed)", () => {
    expect(
      participantStanding({
        winnerBidderId: null,
        bidderId: 10,
        hasLiveBid: false,
      }),
    ).toBe("none");
  });

  it("returns winning for the current winner", () => {
    expect(
      participantStanding({
        winnerBidderId: 10,
        bidderId: 10,
        hasLiveBid: true,
      }),
    ).toBe("winning");
  });

  it("returns outbid when a non-winner still has a live bid", () => {
    expect(
      participantStanding({
        winnerBidderId: 20,
        bidderId: 10,
        hasLiveBid: true,
      }),
    ).toBe("outbid");
  });

  it("returns none when a former winner has no live bid left", () => {
    expect(
      participantStanding({
        winnerBidderId: 20,
        bidderId: 10,
        hasLiveBid: false,
      }),
    ).toBe("none");
  });
});

describe("participantStanding after detach and re-attach", () => {
  // Detach only soft-toggles the lot-bidder map; A's ledger rows stay, so the
  // recomputed standing must still be Outbid once B has taken the lead.
  it("re-attached bidder with a surviving bid reads outbid", () => {
    expect(
      participantStanding({ winnerBidderId: 20, bidderId: 10, hasLiveBid: true }),
    ).toBe("outbid");
  });

  it("re-attached bidder who leads reads winning", () => {
    expect(
      participantStanding({ winnerBidderId: 10, bidderId: 10, hasLiveBid: true }),
    ).toBe("winning");
  });
});
