import { describe, expect, it } from "vitest";
import { checkReopenGate, isReopenActive } from "./reopen-gate.js";

const now = new Date("2026-12-04T10:00:00Z");
const future = new Date("2026-12-05T10:00:00Z");
const base = {
  responseStatus: "submitted" as const,
  stageEnabled: true,
  advancedToNextStage: false,
  reopenUntil: future,
  now,
};

describe("checkReopenGate", () => {
  it("allows a submitted response with a future deadline", () => {
    expect(checkReopenGate(base)).toBeNull();
  });
  it("rejects anything that is not submitted", () => {
    expect(checkReopenGate({ ...base, responseStatus: "draft" })).toBe("only_submitted");
    expect(checkReopenGate({ ...base, responseStatus: "invited" })).toBe("only_submitted");
  });
  it("rejects a skipped stage", () => {
    expect(checkReopenGate({ ...base, stageEnabled: false })).toBe("stage_not_enabled");
  });
  it("rejects a deadline that is not in the future", () => {
    expect(checkReopenGate({ ...base, reopenUntil: now })).toBe("deadline_in_past");
    expect(checkReopenGate({ ...base, reopenUntil: new Date("2026-12-01T00:00:00Z") })).toBe(
      "deadline_in_past",
    );
  });
  it("rejects a bidder already carried into the next stage", () => {
    expect(checkReopenGate({ ...base, advancedToNextStage: true })).toBe("bidder_advanced");
  });
});

describe("isReopenActive", () => {
  const row = {
    responseStatus: "draft",
    reopenedAt: "2026-12-04T09:00:00Z",
    reopenUntil: "2026-12-05T10:00:00Z",
  };
  it("is active before the deadline", () => {
    expect(isReopenActive(row, now.getTime())).toBe(true);
  });
  it("is inactive after the deadline", () => {
    expect(isReopenActive(row, new Date("2026-12-05T10:00:01Z").getTime())).toBe(false);
  });
  it("is inactive when the response is not a draft or was never reopened", () => {
    expect(isReopenActive({ ...row, responseStatus: "submitted" }, now.getTime())).toBe(false);
    expect(isReopenActive({ ...row, reopenedAt: null }, now.getTime())).toBe(false);
    expect(isReopenActive({ ...row, reopenUntil: null }, now.getTime())).toBe(false);
  });
});
