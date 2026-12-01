import { describe, expect, it } from "vitest";
import {
  changeSetOf,
  detectChanges,
  nullAs,
  sameCalendarDay,
  sameFlag,
  sameInstant,
  sameNumber,
  sameScalar,
  sameTimeOfDay,
} from "./field-changes.js";

describe("sameCalendarDay", () => {
  it("treats the browser's IST midnight and the column's UTC midnight as one day", () => {
    // The exact pair behind "Auction date can only be changed when no lot has
    // bids" firing on a save that never touched the date.
    expect(
      sameCalendarDay("2026-11-30T18:30:00.000Z", "2026-12-01T00:00:00.000Z"),
    ).toBe(true);
  });

  it("treats Postgres timestamptz text as the same day as ISO", () => {
    expect(
      sameCalendarDay("2026-11-30T18:30:00.000Z", "2026-12-01 00:00:00+00"),
    ).toBe(true);
  });

  it("still sees a real move to another day", () => {
    expect(
      sameCalendarDay("2026-11-30T18:30:00.000Z", "2026-12-02T00:00:00.000Z"),
    ).toBe(false);
  });

  it("compares null against a value as different", () => {
    expect(sameCalendarDay(null, "2026-12-01T00:00:00.000Z")).toBe(false);
    expect(sameCalendarDay(null, null)).toBe(true);
  });
});

describe("sameInstant", () => {
  it("matches Postgres text against ISO for the same moment", () => {
    expect(
      sameInstant("2026-11-30 18:30:00+00", "2026-11-30T18:30:00.000Z"),
    ).toBe(true);
  });

  it("separates different moments on the same day", () => {
    expect(
      sameInstant("2026-11-30T18:30:00.000Z", "2026-11-30T19:30:00.000Z"),
    ).toBe(false);
  });
});

describe("sameTimeOfDay", () => {
  it("matches HH:mm against the column's HH:mm:ss", () => {
    expect(sameTimeOfDay("09:00", "09:00:00")).toBe(true);
  });

  it("separates different clock times", () => {
    expect(sameTimeOfDay("09:00", "09:30:00")).toBe(false);
  });
});

describe("sameNumber", () => {
  it("matches a Postgres numeric string against a JS number", () => {
    expect(sameNumber("1000.00", 1000)).toBe(true);
  });

  it("separates different amounts", () => {
    expect(sameNumber("1000.00", 1000.5)).toBe(false);
  });
});

describe("nullAs / sameFlag", () => {
  it("reads a null column and a zero form value as the same", () => {
    expect(nullAs(0, sameNumber)(0, null)).toBe(true);
  });

  it("reads a null column and false as the same flag", () => {
    expect(sameFlag(false, null)).toBe(true);
    expect(sameFlag(true, null)).toBe(false);
  });
});

describe("sameScalar", () => {
  it("collapses undefined to null", () => {
    expect(sameScalar(undefined, null)).toBe(true);
  });
});

describe("detectChanges", () => {
  const row = {
    auctionDate: "2026-12-01 00:00:00+00",
    publishedAt: "2026-12-01 05:30:00+00",
    isRankBased: true,
    noBidExtensionCountMax: null as number | null,
  };

  it("reports nothing changed for a full-body resend of equal values", () => {
    const changed = detectChanges(
      row,
      {
        auctionDate: "2026-11-30T18:30:00.000Z",
        publishedAt: "2026-12-01T05:30:00.000Z",
        isRankBased: true,
        noBidExtensionCountMax: 0,
      },
      {
        auctionDate: sameCalendarDay,
        publishedAt: sameInstant,
        noBidExtensionCountMax: nullAs(0, sameNumber),
      },
    );
    expect(changed.size).toBe(0);
  });

  it("reports only the field the user actually moved", () => {
    const changed = detectChanges(
      row,
      {
        auctionDate: "2026-11-30T18:30:00.000Z",
        publishedAt: "2026-12-01T07:00:00.000Z",
        isRankBased: true,
      },
      { auctionDate: sameCalendarDay, publishedAt: sameInstant },
    );
    expect(changed.fields).toEqual(["publishedAt"]);
    expect(changed.has("publishedAt")).toBe(true);
    expect(changed.has("auctionDate")).toBe(false);
  });

  it("never counts an absent key as a change", () => {
    const changed = detectChanges(row, { isRankBased: undefined }, {});
    expect(changed.size).toBe(0);
  });

  it("falls back to a scalar compare for unlisted keys", () => {
    const changed = detectChanges(row, { isRankBased: false }, {});
    expect(changed.fields).toEqual(["isRankBased"]);
  });

  it("can read the row under a different key", () => {
    const changed = detectChanges(
      { ipAddressRestrictionEnabled: null },
      { ipRestriction: false },
      { ipRestriction: { rowKey: "ipAddressRestrictionEnabled", same: sameFlag } },
    );
    expect(changed.size).toBe(0);
  });
});

describe("changeSetOf", () => {
  it("answers any() across a list", () => {
    const set = changeSetOf(["a", "b"]);
    expect(set.any(["c", "b"])).toBe(true);
    expect(set.any(["c"])).toBe(false);
  });
});
