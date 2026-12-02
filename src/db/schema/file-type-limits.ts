import { check, integer, pgTable, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { fileUploadTypeEnum } from "./question-templates.js";
import { users } from "./users.js";

// Max upload size per file-type category (Settings > Masters > File Types).
// One fixed row per FILE_UPLOAD_TYPES value; admins edit the size only.
export const fileTypeLimits = pgTable(
  "file_type_limits",
  {
    id: integer("id").primaryKey().notNull(),
    fileType: fileUploadTypeEnum("file_type").notNull().unique(),
    maxSizeMb: integer("max_size_mb").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }),
    createdBy: integer("created_by").references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }),
    updatedBy: integer("updated_by").references(() => users.id),
  },
  (t) => [check("file_type_limits_max_size_mb_range", sql`${t.maxSizeMb} BETWEEN 1 AND 100`)],
);
