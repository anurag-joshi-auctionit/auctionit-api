import { describe, expect, it } from "vitest";
import { diffStageEnabledFlags } from "./stage-config-changes.js";

describe("diffStageEnabledFlags", () => {
  it("reports nothing for a resend that enables nothing, with no rows yet", () => {
    // A forward auction has no stage rows. Re-saving its settings must not look
    // like a stage change, or the save is refused as "reverse auctions only".
    expect(diffStageEnabledFlags([], [])).toEqual([]);
  });

  it("reports nothing for a resend matching the stored flags", () => {
    expect(
      diffStageEnabledFlags(
        [
          { stageKey: "rfi", enabled: true },
          { stageKey: "rfp", enabled: false },
          { stageKey: "rfq", enabled: false },
        ],
        ["rfi"],
      ),
    ).toEqual([]);
  });

  it("treats a stage with no row as disabled when it is being enabled", () => {
    expect(diffStageEnabledFlags([], ["rfi"])).toEqual([
      { stageKey: "rfi", enabled: true },
    ]);
  });

  it("reports a stage being switched off", () => {
    expect(
      diffStageEnabledFlags([{ stageKey: "rfq", enabled: true }], []),
    ).toEqual([{ stageKey: "rfq", enabled: false }]);
  });

  it("reports only the stages that moved", () => {
    expect(
      diffStageEnabledFlags(
        [
          { stageKey: "rfi", enabled: true },
          { stageKey: "rfp", enabled: true },
        ],
        ["rfi", "rfq"],
      ).sort((a, b) => a.stageKey.localeCompare(b.stageKey)),
    ).toEqual([
      { stageKey: "rfp", enabled: false },
      { stageKey: "rfq", enabled: true },
    ]);
  });
});
