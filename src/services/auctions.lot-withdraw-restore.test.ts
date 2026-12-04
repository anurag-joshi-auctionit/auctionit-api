import { beforeEach, describe, expect, it, vi } from "vitest";

const { executeQueue, updateCalls } = vi.hoisted(() => ({
  executeQueue: [] as Array<{ rows: unknown[] }>,
  updateCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock("../db/index.js", () => {
  const tx = {
    execute: vi.fn(async () => executeQueue.shift() ?? { rows: [] }),
    update: vi.fn(() => ({
      set: vi.fn((values: Record<string, unknown>) => {
        updateCalls.push(values);
        const result: Record<string, unknown> = {
          returning: vi.fn(async () => [{ id: 7 }]),
        };
        result.where = vi.fn(() => result);
        return result;
      }),
    })),
  };
  return {
    db: { transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)) },
  };
});

vi.mock("./emd-settlement.service.js", () => ({
  emdSettlementService: { enqueue: vi.fn(async () => undefined) },
}));

const { pgWithdrawLot, pgRestoreLot } = await import("./auctions-pg.service.js");

describe("pgWithdrawLot", () => {
  beforeEach(() => {
    executeQueue.length = 0;
    updateCalls.length = 0;
  });

  it("returns not_found for an unknown lot", async () => {
    executeQueue.push({ rows: [] });
    expect(await pgWithdrawLot(1, 7, 9)).toBe("not_found");
  });

  it("returns already_withdrawn for an inactive lot", async () => {
    executeQueue.push({ rows: [{ is_active: false }] });
    expect(await pgWithdrawLot(1, 7, 9)).toBe("already_withdrawn");
  });

  it("refuses to withdraw a lot that has bids", async () => {
    executeQueue.push({ rows: [{ is_active: true }] }, { rows: [{ id: 1 }] });
    expect(await pgWithdrawLot(1, 7, 9)).toBe("has_bids");
    expect(updateCalls).toHaveLength(0);
  });

  it("refuses to withdraw the last active lot of a published auction", async () => {
    executeQueue.push(
      { rows: [{ is_active: true }] },
      { rows: [] },
      { rows: [{ status: "published" }] },
      { rows: [{ n: 1 }] },
    );
    expect(await pgWithdrawLot(1, 7, 9)).toBe("last_lot");
    expect(updateCalls).toHaveLength(0);
  });

  it("allows withdrawing the last lot of a draft auction", async () => {
    executeQueue.push(
      { rows: [{ is_active: true }] },
      { rows: [] },
      { rows: [{ status: "draft" }] },
    );
    expect(await pgWithdrawLot(1, 7, 9)).toBe("ok");
  });

  it("withdraws a lot with no bids", async () => {
    executeQueue.push(
      { rows: [{ is_active: true }] },
      { rows: [] },
      { rows: [{ status: "published" }] },
      { rows: [{ n: 2 }] },
    );
    expect(await pgWithdrawLot(1, 7, 9)).toBe("ok");
    expect(updateCalls[0]).toEqual(
      expect.objectContaining({ isActive: false, updatedBy: 9 }),
    );
  });
});

describe("pgRestoreLot", () => {
  beforeEach(() => {
    executeQueue.length = 0;
    updateCalls.length = 0;
  });

  it("returns not_found for an unknown lot", async () => {
    executeQueue.push({ rows: [] });
    expect(await pgRestoreLot(1, 7, 9)).toBe("not_found");
  });

  it("returns not_withdrawn for an active lot", async () => {
    executeQueue.push({ rows: [{ is_active: true }] });
    expect(await pgRestoreLot(1, 7, 9)).toBe("not_withdrawn");
    expect(updateCalls).toHaveLength(0);
  });

  it("reactivates a withdrawn lot", async () => {
    executeQueue.push({ rows: [{ is_active: false }] });
    expect(await pgRestoreLot(1, 7, 9)).toBe("ok");
    expect(updateCalls[0]).toEqual(
      expect.objectContaining({ isActive: true, updatedBy: 9 }),
    );
  });
});
