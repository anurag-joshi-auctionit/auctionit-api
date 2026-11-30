import { describe, expect, it } from "vitest";
import {
  areEnabledRaStagesPublishReady,
  questionBearingStageIds,
  type EnabledStageForPublish,
} from "./publish-gate.js";

const window = {
  startsAt: "2026-11-01T10:00:00.000Z",
  endsAt: "2026-11-02T10:00:00.000Z",
};

const rfi: EnabledStageForPublish = { id: 1, stageKey: "rfi", ...window };
const rfp: EnabledStageForPublish = { id: 2, stageKey: "rfp", ...window };
const rfq: EnabledStageForPublish = { id: 3, stageKey: "rfq", ...window };

describe("areEnabledRaStagesPublishReady", () => {
  it("passes when every stage is skipped — stages are optional", () => {
    expect(areEnabledRaStagesPublishReady([], new Map())).toBe(true);
  });

  it("fails an enabled stage missing its start or end time", () => {
    expect(
      areEnabledRaStagesPublishReady(
        [{ ...rfi, startsAt: null }],
        new Map([[1, 2]]),
      ),
    ).toBe(false);
    expect(
      areEnabledRaStagesPublishReady(
        [{ ...rfi, endsAt: null }],
        new Map([[1, 2]]),
      ),
    ).toBe(false);
  });

  it("requires questions on RFI/RFP but not on RFQ", () => {
    expect(areEnabledRaStagesPublishReady([rfi], new Map())).toBe(false);
    expect(areEnabledRaStagesPublishReady([rfp], new Map())).toBe(false);
    expect(areEnabledRaStagesPublishReady([rfq], new Map())).toBe(true);
  });

  it("passes when every enabled stage is configured", () => {
    expect(
      areEnabledRaStagesPublishReady(
        [rfi, rfp, rfq],
        new Map([
          [1, 3],
          [2, 5],
        ]),
      ),
    ).toBe(true);
  });

  it("fails when one of several enabled stages is unconfigured", () => {
    expect(
      areEnabledRaStagesPublishReady([rfi, rfp], new Map([[1, 3]])),
    ).toBe(false);
  });
});

describe("questionBearingStageIds", () => {
  it("lists the enabled RFI/RFP ids and leaves RFQ out", () => {
    expect(questionBearingStageIds([rfi, rfp, rfq])).toEqual([1, 2]);
    expect(questionBearingStageIds([rfq])).toEqual([]);
  });
});
