import { defineConfig } from "vitest/config";

/**
 * Default run is hermetic: no .env is loaded (see the guard in src/env.ts) and
 * DATABASE_URL points at an unused localhost database, so nothing can reach a
 * real server.
 *
 * DB_BACKED_TESTS genuinely need a live Postgres. They mock the
 * auctions-pg.service wrappers but auction-lot-import.service.ts:370 calls
 * db.select() directly, so the query escapes the mocks. They are excluded here
 * and run via `pnpm test:db`, which opts back into .env.
 *
 * TODO: mock ../db/index.js in these two files (or point test:db at a
 * disposable Postgres service container) and fold them back into the default run.
 */
const DB_BACKED_TESTS = [
  "src/services/auction-lot-import.upsert.test.ts",
  "src/services/auction-lot-import.display-order.test.ts",
];

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", ...DB_BACKED_TESTS],
    setupFiles: ["./vitest.setup.ts"],
  },
});
