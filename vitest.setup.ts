// Hermetic test environment. env.ts skips dotenv when VITEST is set (see the
// comment there), so every value a test needs must come from here. Keep these
// unroutable/dummy on purpose: a test that tries to reach a real database or
// a live HTTP endpoint should fail fast rather than hang or hit production.
process.env.DATABASE_URL ??= "postgres://test:test@127.0.0.1:5432/auctionit_test";

// Match the server: restore zod 3 default message wording.
import { installZodErrorMap } from "./src/zod-setup.js";
installZodErrorMap();
