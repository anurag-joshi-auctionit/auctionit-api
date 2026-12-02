import { describe, expect, it } from "vitest";
import { istHm, lotTimeChanged, lotTimeToIso } from "./lot-times.js";

const AUCTION_DATE = "2026-07-31T00:00:00.000Z"; // UTC-midnight encoding of 31 Jul

describe("lotTimeToIso", () => {
  it("combines the auction calendar day with an IST time of day", () => {
    expect(lotTimeToIso("11:29", AUCTION_DATE)).toBe("2026-07-31T05:59:00.000Z");
    expect(lotTimeToIso("11:29:30", AUCTION_DATE)).toBe("2026-07-31T05:59:30.000Z");
  });

  it("is null for blank time or missing date", () => {
    expect(lotTimeToIso("", AUCTION_DATE)).toBeNull();
    expect(lotTimeToIso(null, AUCTION_DATE)).toBeNull();
    expect(lotTimeToIso("11:29", null)).toBeNull();
  });
});

describe("lotTimeChanged", () => {
  it("compares the submitted time to the stored instant to the minute", () => {
    const stored = "2026-07-31T05:59:00.000Z"; // 11:29 IST
    expect(lotTimeChanged("11:29", stored)).toBe(false);
    expect(lotTimeChanged("11:29:00", stored)).toBe(false);
    expect(lotTimeChanged("12:17", stored)).toBe(true);
  });

  it("treats a set time over a null stored value as changed", () => {
    expect(lotTimeChanged("11:29", null)).toBe(true);
  });

  it("reads an extended end that spilled past midnight as its wall time", () => {
    // 00:03 IST on 1 Aug — resubmitting "00:03" is not a change.
    const stored = "2026-07-31T18:33:00.000Z";
    expect(istHm(stored)).toBe("00:03");
    expect(lotTimeChanged("00:03", stored)).toBe(false);
  });
});
