import { describe, expect, it } from "vitest";
import { stageToggleBlock, type StageToggleFacts } from "./stage-toggle-gate.js";

const empty = { invitedCount: 0, draftCount: 0, submittedCount: 0 };

const draftAuction: StageToggleFacts = {
  auctionStatus: "draft",
  biddingStarted: false,
  ...empty,
};
const publishedAuction: StageToggleFacts = { ...draftAuction, auctionStatus: "published" };

describe("stageToggleBlock", () => {
  it("lets a draft auction toggle freely either way", () => {
    expect(stageToggleBlock(draftAuction, true)).toBeNull();
    expect(stageToggleBlock(draftAuction, false)).toBeNull();
  });

  it("refuses to enable a stage once the auction is published", () => {
    // The publish gate only runs at publish time, so a stage switched on
    // afterwards would never be checked for configuration.
    expect(stageToggleBlock(publishedAuction, true)).toBe("enable_requires_draft_auction");
  });

  it("still lets an empty stage be skipped after publish", () => {
    expect(stageToggleBlock(publishedAuction, false)).toBeNull();
  });

  it("blocks a disable on submitted, then draft, then invited", () => {
    expect(
      stageToggleBlock(
        { ...publishedAuction, invitedCount: 3, draftCount: 2, submittedCount: 1 },
        false,
      ),
    ).toBe("disable_has_submitted");
    expect(
      stageToggleBlock({ ...publishedAuction, invitedCount: 3, draftCount: 2 }, false),
    ).toBe("disable_has_draft");
    expect(stageToggleBlock({ ...publishedAuction, invitedCount: 3 }, false)).toBe(
      "disable_has_invited",
    );
  });

  it("frees the stage again once its bidders are removed", () => {
    // The counts are per-stage, so clearing carried-forward bidders out of one
    // stage is enough — this is what keeps a disable reachable.
    const blocked = { ...publishedAuction, invitedCount: 7 };
    expect(stageToggleBlock(blocked, false)).toBe("disable_has_invited");
    expect(stageToggleBlock({ ...blocked, invitedCount: 0 }, false)).toBeNull();
  });

  it("freezes both directions once bidding has started", () => {
    const started = { ...publishedAuction, biddingStarted: true };
    expect(stageToggleBlock(started, true)).toBe("auction_started");
    expect(stageToggleBlock(started, false)).toBe("auction_started");
  });

  it("ignores a past start time while the auction is still a draft", () => {
    // A draft's date is still being worked on and may sit in the past
    // mid-setup; nobody can see the auction, so nothing needs freezing.
    const started = { ...draftAuction, biddingStarted: true };
    expect(stageToggleBlock(started, true)).toBeNull();
    expect(stageToggleBlock(started, false)).toBeNull();
  });

  it("freezes both directions on a closed or archived auction", () => {
    for (const auctionStatus of ["closed", "archived"]) {
      expect(stageToggleBlock({ ...draftAuction, auctionStatus }, true)).toBe(
        "auction_not_editable",
      );
      expect(stageToggleBlock({ ...draftAuction, auctionStatus }, false)).toBe(
        "auction_not_editable",
      );
    }
  });

  it("puts the auction-level blocks ahead of the per-stage counts", () => {
    expect(
      stageToggleBlock(
        { ...publishedAuction, biddingStarted: true, submittedCount: 4 },
        false,
      ),
    ).toBe("auction_started");
  });
});
