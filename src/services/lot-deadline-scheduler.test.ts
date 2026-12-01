import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const execute = vi.fn();
vi.mock("../db/index.js", () => ({ db: { execute } }));

const { LotDeadlineScheduler } = await import("./lot-deadline-scheduler.js");

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("LotDeadlineScheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    execute.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires the tick at the soonest deadline, not on a blind poll", async () => {
    execute.mockResolvedValue({ rows: [{ ms: "1500" }] });
    const run = vi.fn().mockResolvedValue(undefined);
    const s = new LotDeadlineScheduler();
    s.start(run);
    await flush();

    await vi.advanceTimersByTimeAsync(1400);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("re-arms to the new soonest deadline when an end time moves", async () => {
    execute.mockResolvedValueOnce({ rows: [{ ms: "60000" }] });
    const run = vi.fn().mockResolvedValue(undefined);
    const s = new LotDeadlineScheduler();
    s.start(run);
    await flush();

    // A lot is extended/added with a nearer end: timer is pulled in.
    execute.mockResolvedValue({ rows: [{ ms: "500" }] });
    await s.rearm();
    await vi.advanceTimersByTimeAsync(600);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("does not arm when no lot has a pending deadline", async () => {
    execute.mockResolvedValue({ rows: [{ ms: null }] });
    const run = vi.fn().mockResolvedValue(undefined);
    const s = new LotDeadlineScheduler();
    s.start(run);
    await flush();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(run).not.toHaveBeenCalled();
  });
});
