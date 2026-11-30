import { describe, expect, it } from "vitest";
import { enteredBefore, partitionByPresence } from "./carry-forward.js";

describe("partitionByPresence", () => {
  const a = { bidderId: 1 };
  const b = { bidderId: 2 };
  const c = { bidderId: 3 };

  it("promotes everyone when the target stage is empty", () => {
    const { toPromote, alreadyPresent } = partitionByPresence([a, b], new Set());
    expect(toPromote).toEqual([a, b]);
    expect(alreadyPresent).toEqual([]);
  });

  it("skips bidders already in the target stage rather than failing", () => {
    const { toPromote, alreadyPresent } = partitionByPresence(
      [a, b, c],
      new Set([2]),
    );
    expect(toPromote).toEqual([a, c]);
    expect(alreadyPresent).toEqual([b]);
  });

  it("promotes nobody on a re-run, which is what makes the action idempotent", () => {
    const { toPromote, alreadyPresent } = partitionByPresence(
      [a, b],
      new Set([1, 2]),
    );
    expect(toPromote).toEqual([]);
    expect(alreadyPresent).toEqual([a, b]);
  });

  it("handles an empty shortlist", () => {
    expect(partitionByPresence([], new Set([1]))).toEqual({
      toPromote: [],
      alreadyPresent: [],
    });
  });
});

describe("enteredBefore", () => {
  it("is true for a bidder carried forward from an earlier stage", () => {
    expect(enteredBefore("rfi", "rfp")).toBe(true);
    expect(enteredBefore("rfi", "rfq")).toBe(true);
    expect(enteredBefore("rfp", "rfq")).toBe(true);
  });

  it("is false for a bidder invited directly at the target stage", () => {
    // Their RFP place is their own, so reversing an RFI shortlist must not take it.
    expect(enteredBefore("rfp", "rfp")).toBe(false);
    expect(enteredBefore("rfq", "rfq")).toBe(false);
  });

  it("is false when the bidder entered after the target stage", () => {
    expect(enteredBefore("rfq", "rfi")).toBe(false);
    expect(enteredBefore("rfp", "rfi")).toBe(false);
  });

  it("treats a null entry stage as the earliest stage", () => {
    expect(enteredBefore(null, "rfp")).toBe(true);
    expect(enteredBefore(null, "rfi")).toBe(false);
  });
});
