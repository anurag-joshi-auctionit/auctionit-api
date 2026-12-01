import { beforeEach, describe, expect, it, vi } from "vitest";

const invalidate = vi.fn();
const sseSend = vi.fn();
const socketEmit = vi.fn();
const getSnapshot = vi.fn();

vi.mock("../db/index.js", () => ({ db: {} }));
vi.mock("../lib/auctions/rank.js", () => ({ loadRankings: vi.fn() }));
vi.mock("../lib/live-timing.js", () => ({
  timedLive: (_n: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("../services/client-scope.js", () => ({
  isPortalClientRole: () => false,
  userCanAccessAuction: vi.fn(),
}));
vi.mock("../live/visibility.js", () => ({
  invalidateBidderVisibility: (id: number) => invalidate(id),
  resolveAuctionVisibility: async () => ({ lotIds: null }),
}));
vi.mock("../live/sse-hub.js", () => ({
  ssePublishStanding: vi.fn(),
  sseBidderClients: (_a: number, ids: Set<number>) =>
    ids.has(7)
      ? [
          {
            user: { id: 1, bidderId: 7, isAdmin: false, roleCode: "BIDDER" },
            send: sseSend,
          },
        ]
      : [],
}));
vi.mock("../services/live-auction.service.js", () => ({
  liveAuctionService: { getSnapshot: (...a: unknown[]) => getSnapshot(...a) },
  projectDeltaForAudience: vi.fn(),
}));
vi.mock("../live/socket.js", () => {
  const mk = (bidderId: number) => ({
    data: {
      user: { id: bidderId, bidderId, isAdmin: false, roleCode: "BIDDER" },
    },
    emit: (...a: unknown[]) => socketEmit(bidderId, ...a),
  });
  return {
    emitToAuctionAdmins: vi.fn(),
    emitToAuctionClients: vi.fn(),
    emitToAuctionPublic: vi.fn(),
    getIo: () => ({
      in: () => ({ fetchSockets: async () => [mk(7), mk(8)] }),
    }),
  };
});

import { refreshBidderSessions } from "./broadcast.js";

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("refreshBidderSessions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSnapshot.mockImplementation(async (_a: number, opts: { bidderId: number }) => ({
      lots: [{ id: 1, yourStatus: "outbid" }],
      for: opts.bidderId,
    }));
  });

  it("clears cached visibility for every affected bidder", () => {
    refreshBidderSessions(5, [7, 7, 9]);
    expect(invalidate.mock.calls.map((c) => c[0]).sort()).toEqual([7, 9]);
  });

  it("re-sends a personalised snapshot only to the affected bidder's sockets", async () => {
    refreshBidderSessions(5, [7]);
    await flush();
    expect(getSnapshot).toHaveBeenCalledTimes(2); // socket + SSE for bidder 7
    expect(getSnapshot).toHaveBeenCalledWith(
      5,
      expect.objectContaining({ audience: "bidder", bidderId: 7 }),
    );
    expect(socketEmit).toHaveBeenCalledTimes(1);
    expect(socketEmit).toHaveBeenCalledWith(
      7,
      "live:snapshot",
      expect.objectContaining({ lots: [{ id: 1, yourStatus: "outbid" }] }),
    );
  });

  it("also pushes the snapshot over SSE", async () => {
    refreshBidderSessions(5, [7]);
    await flush();
    expect(sseSend).toHaveBeenCalledWith(
      "live:snapshot",
      expect.objectContaining({ for: 7 }),
    );
  });

  it("does nothing for an empty bidder list", async () => {
    refreshBidderSessions(5, []);
    await flush();
    expect(invalidate).not.toHaveBeenCalled();
    expect(getSnapshot).not.toHaveBeenCalled();
  });
});
