import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import { env } from "./env.js";
import { routeMounts } from "./routes/mounts.js";

/**
 * The app used by route tests.
 *
 * It mounts from `routeMounts` - the SAME list `src/index.ts` and the OpenAPI
 * route inventory walk - so there is one mounting path and a router added there
 * cannot silently bypass this app. Previously this file hand-listed 7 routers
 * while production mounted 45, and nothing detected the divergence.
 *
 * Route tests call it with no arguments, which mounts everything and is the
 * most production-like shape. `prefixes` is there for a test that wants to
 * narrow the surface; an unknown prefix throws rather than silently mounting
 * nothing, so a rename in `mounts.ts` cannot pass as a no-op.
 *
 * Deliberately NOT mounted under `env.API_PREFIX`: routers see prefix-relative
 * paths either way, so the prefix would only add noise to every test URL.
 */
export function createApp(opts?: { prefixes?: readonly string[] }) {
  const app = express();

  if (env.NODE_ENV === "development" || env.NODE_ENV === "local") {
    app.use(cors({ origin: true, credentials: true }));
  }
  app.use(express.json({ limit: Infinity }));
  app.use(cookieParser());

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  const wanted = opts?.prefixes;
  if (wanted) {
    const known = new Set(routeMounts.map((m) => m.prefix));
    const unknown = wanted.filter((p) => !known.has(p));
    if (unknown.length > 0) {
      throw new Error(
        `createApp: prefix not in routeMounts: ${unknown.join(", ")}. ` +
          `Either it was renamed in src/routes/mounts.ts, or the caller has a typo.`,
      );
    }
  }

  for (const { prefix, router } of routeMounts) {
    if (wanted && !wanted.includes(prefix)) continue;
    app.use(prefix, router);
  }

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      console.error(err);
      res.status(500).json({ error: "Internal server error" });
    },
  );

  return app;
}
