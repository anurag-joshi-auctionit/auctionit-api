import { defineConfig } from "vitest/config";

/** The DB-backed tests excluded from the default run. Needs a reachable Postgres. */
export default defineConfig({
  test: {
    include: [
      "src/services/auction-lot-import.upsert.test.ts",
      "src/services/auction-lot-import.display-order.test.ts",
    ],
    testTimeout: 30_000,
  },
});
