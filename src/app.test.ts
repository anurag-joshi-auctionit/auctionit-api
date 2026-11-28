import { describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";

// Same partial mock as the route tests: building the app loads every router,
// and some of them need middleware this file does not care about.
vi.mock("./auth/middleware.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./auth/middleware.js")>()),
  requireAuth: (_req: Request, _res: Response, next: NextFunction) => next(),
  requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
}));

const { createApp } = await import("./app.js");
const { routeMounts } = await import("./routes/mounts.js");

/**
 * The test app used to hand-list 7 routers while production mounted 45, and
 * nothing detected the divergence - a route test could pass against an app that
 * no longer resembled the server. `createApp` now builds from `routeMounts`,
 * and these cases pin that property so it cannot quietly regress.
 */
describe("createApp", () => {
  it("mounts every prefix in routeMounts when none are requested", () => {
    const app = createApp();
    const mounted = new Set(
      (app._router ?? app.router).stack
        .filter((l: { name: string }) => l.name === "router")
        .map((l: { regexp: RegExp }) => l.regexp.source),
    );
    // One express layer per mount; several mounts share a prefix (/auctions/me,
    // /auctions), so compare counts of DISTINCT prefixes rather than layers.
    const distinctPrefixes = new Set(routeMounts.map((m) => m.prefix));
    expect(distinctPrefixes.size).toBeGreaterThan(30);
    expect(mounted.size).toBe(distinctPrefixes.size);
  });

  it("mounts only what is asked for", () => {
    const app = createApp({ prefixes: ["/clients"] });
    const routerLayers = (app._router ?? app.router).stack.filter(
      (l: { name: string }) => l.name === "router",
    );
    expect(routerLayers).toHaveLength(1);
  });

  it("throws on a prefix that is not in routeMounts — a rename cannot pass silently", () => {
    expect(() => createApp({ prefixes: ["/clients", "/not-a-real-mount"] })).toThrow(
      /not in routeMounts: \/not-a-real-mount/,
    );
  });

  it("serves /health", async () => {
    const request = (await import("supertest")).default;
    const res = await request(createApp({ prefixes: [] })).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });
});
