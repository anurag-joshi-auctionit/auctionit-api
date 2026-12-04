import { describe, expect, it } from "vitest";
import { AuctionsValidationMessages } from "../../messages/auctions/messages.js";
import { planEmdRangePatch, type StoredEmdRange } from "./emd-range-patch.js";

const stored: StoredEmdRange[] = [
  { lotEmdId: 10, lotDisplayOrderFrom: 1, lotDisplayOrderTo: 2, emd: 7000, displayOrder: 1 },
  { lotEmdId: 11, lotDisplayOrderFrom: 3, lotDisplayOrderTo: 4, emd: 6000, displayOrder: 2 },
];

describe("planEmdRangePatch", () => {
  it("is a no-op for an empty patch", () => {
    const plan = planEmdRangePatch(stored, {});
    expect(plan).toMatchObject({ ok: true, deleteIds: [], updates: [], inserts: [] });
    if (plan.ok) expect(plan.after).toHaveLength(2);
  });

  it("skips upserts that do not change anything", () => {
    const plan = planEmdRangePatch(stored, {
      upserts: [{ lotEmdId: 10, lotDisplayOrderFrom: 1, lotDisplayOrderTo: 2, emd: 7000, displayOrder: 1 }],
    });
    expect(plan).toMatchObject({ ok: true, updates: [], inserts: [] });
  });

  it("updates, inserts and deletes in one patch, keeping untouched ids", () => {
    const plan = planEmdRangePatch(stored, {
      upserts: [
        { lotEmdId: 10, lotDisplayOrderFrom: 1, lotDisplayOrderTo: 2, emd: 9000, displayOrder: 1 },
        { lotDisplayOrderFrom: 5, lotDisplayOrderTo: 6, emd: 100 },
      ],
      deletes: [11],
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.deleteIds).toEqual([11]);
    expect(plan.updates).toEqual([
      { lotEmdId: 10, lotDisplayOrderFrom: 1, lotDisplayOrderTo: 2, emd: 9000, displayOrder: 1 },
    ]);
    expect(plan.inserts).toEqual([
      { displayOrder: 2, lotDisplayOrderFrom: 5, lotDisplayOrderTo: 6, emd: 100 },
    ]);
    expect(plan.untouched).toEqual([]);
    expect(plan.after.map((r) => r.lotEmdId)).toEqual([10, null]);
  });

  it("rejects unknown, double-touched and deleted-and-upserted ids", () => {
    const row = { lotDisplayOrderFrom: 1, lotDisplayOrderTo: 2, emd: 1 };
    for (const patch of [
      { deletes: [99] },
      { upserts: [{ lotEmdId: 99, ...row }] },
      { upserts: [{ lotEmdId: 10, ...row }, { lotEmdId: 10, ...row }] },
      { deletes: [10], upserts: [{ lotEmdId: 10, ...row }] },
    ]) {
      expect(planEmdRangePatch(stored, patch)).toEqual({
        ok: false,
        message: AuctionsValidationMessages.EMD_RANGE_NOT_FOUND,
      });
    }
  });

  it("rejects bad row values", () => {
    expect(
      planEmdRangePatch(stored, {
        upserts: [{ lotDisplayOrderFrom: 5, lotDisplayOrderTo: 4, emd: 1 }],
      }),
    ).toEqual({ ok: false, message: AuctionsValidationMessages.EMD_RANGE_TO_GTE_FROM });
    expect(
      planEmdRangePatch(stored, {
        upserts: [{ lotDisplayOrderFrom: 5, lotDisplayOrderTo: 6, emd: 0 }],
      }),
    ).toEqual({
      ok: false,
      message: AuctionsValidationMessages.EMD_RANGE_AMOUNT_MUST_BE_POSITIVE,
    });
  });
});
