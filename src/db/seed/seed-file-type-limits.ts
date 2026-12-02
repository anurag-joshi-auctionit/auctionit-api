import pg from "pg";
import { env } from "../../env.js";
import { FILE_UPLOAD_TYPES } from "../schema/question-templates.js";
import { DEFAULT_FILE_TYPE_LIMITS_MB } from "../../lib/file-type-limits/constants.js";
import { SEED_DEFAULT_USER_ID } from "./audit-user.js";

// One fixed row per upload category. DO NOTHING on conflict so re-running the
// seed never overwrites a limit an admin has since changed.
const INSERT_SQL = `
INSERT INTO file_type_limits (id, file_type, max_size_mb, created_at, created_by)
VALUES ($1, $2, $3, NOW(), $4)
ON CONFLICT (file_type) DO NOTHING
`;

async function main() {
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL });
  try {
    let inserted = 0;
    for (const [index, fileType] of FILE_UPLOAD_TYPES.entries()) {
      const result = await pool.query(INSERT_SQL, [
        index + 1,
        fileType,
        DEFAULT_FILE_TYPE_LIMITS_MB[fileType],
        SEED_DEFAULT_USER_ID,
      ]);
      inserted += result.rowCount ?? 0;
    }
    console.log(`Inserted ${inserted} file type limits.`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
