import { describe, expect, it } from "vitest";
import { AuctionRaStagesErrorMessages } from "../../messages/auction-ra-stages/messages.js";
import {
  stageEntryStatusBlock,
  type StageEntryBlock,
  type StageForEntry,
} from "./stage-entry-gate.js";

const configured = {
  startsAt: "2026-11-01T10:00:00.000Z",
  endsAt: "2026-11-02T10:00:00.000Z",
};

const open: StageForEntry = { enabled: true, status: "published", ...configured };

describe("stageEntryStatusBlock", () => {
  it("lets a bidder into an enabled, published, configured stage", () => {
    expect(stageEntryStatusBlock(open)).toBeNull();
  });

  it("reports a closed stage as closed, not as not-published", () => {
    // The regression this gate exists for: `status !== "published"` alone
    // swallowed `closed` and told the admin to publish a stage that had
    // already run.
    expect(stageEntryStatusBlock({ ...open, status: "closed" })).toBe("closed");
  });

  it("reports a stage still waiting on the auction as not-published", () => {
    expect(stageEntryStatusBlock({ ...open, status: "draft" })).toBe("notPublished");
  });

  it("reports a published stage missing its window as not-configured", () => {
    expect(stageEntryStatusBlock({ ...open, startsAt: null })).toBe("notConfigured");
    expect(stageEntryStatusBlock({ ...open, endsAt: null })).toBe("notConfigured");
  });

  it("puts notEnabled ahead of every other block", () => {
    // A skipped stage keeps whatever status it had when it was skipped, so
    // nothing downstream may trust it.
    for (const status of ["draft", "published", "closed"]) {
      expect(stageEntryStatusBlock({ ...open, enabled: false, status })).toBe("notEnabled");
    }
    expect(
      stageEntryStatusBlock({ enabled: false, status: "published", startsAt: null, endsAt: null }),
    ).toBe("notEnabled");
  });
});

/**
 * `assertStageReadyForEntry` promises invite and carry-forward can never drift,
 * because they share one gate and differ only in wording. That only holds while
 * both bags answer every block with their own distinct sentence — so check it
 * rather than trust it.
 */
describe("entry-block wording", () => {
  const blocks: Exclude<StageEntryBlock, null>[] = [
    "notEnabled",
    "closed",
    "notPublished",
    "notConfigured",
  ];

  const inviteBag = {
    notEnabled: AuctionRaStagesErrorMessages.ENTRY_STAGE_NOT_ENABLED,
    closed: AuctionRaStagesErrorMessages.ENTRY_STAGE_CLOSED,
    notPublished: AuctionRaStagesErrorMessages.ENTRY_STAGE_NOT_PUBLISHED,
    notConfigured: AuctionRaStagesErrorMessages.ENTRY_STAGE_NOT_CONFIGURED,
  };
  const carryForwardBag = {
    notEnabled: AuctionRaStagesErrorMessages.CARRY_FORWARD_STAGE_NOT_ENABLED,
    closed: AuctionRaStagesErrorMessages.CARRY_FORWARD_TARGET_CLOSED,
    notPublished: AuctionRaStagesErrorMessages.CARRY_FORWARD_TARGET_NOT_PUBLISHED,
    notConfigured: AuctionRaStagesErrorMessages.CARRY_FORWARD_TARGET_NOT_CONFIGURED,
  };

  it.each([
    ["invite", inviteBag],
    ["carry forward", carryForwardBag],
  ])("gives %s a distinct, non-empty message for every block", (_name, bag) => {
    const messages = blocks.map((block) => bag[block]);
    for (const message of messages) expect(message.length).toBeGreaterThan(0);
    expect(new Set(messages).size).toBe(blocks.length);
  });

  it("never reuses one path's wording for the other", () => {
    for (const block of blocks) {
      expect(inviteBag[block]).not.toBe(carryForwardBag[block]);
    }
  });
});
