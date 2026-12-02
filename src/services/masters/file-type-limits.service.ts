import { asc, eq } from "drizzle-orm";
import { MastersErrorMessages } from "../../messages/masters/messages.js";
import { db } from "../../db/index.js";
import { fileTypeLimits } from "../../db/schema/file-type-limits.js";
import type { FileUploadType } from "../../db/schema/question-templates.js";
import { MASTERS_CACHE_TTL_SECONDS, withCache } from "../../lib/cache.js";
import {
  DEFAULT_FILE_TYPE_LIMITS_MB,
  type FileTypeLimitsMb,
} from "../../lib/file-type-limits/constants.js";
import type { PatchFileTypeLimitInput } from "../../lib/file-type-limits/schemas.js";
import { EXTENSIONS_BY_FILE_UPLOAD_TYPE } from "../../lib/auction-ra-stages/r2-keys.js";
import { formatUtcNow } from "../../shared/date.js";

export const FILE_TYPE_LIMITS_CACHE_PREFIX = "cache:masters:file-type-limits";

export type FileTypeLimitDto = {
  id: number;
  fileType: FileUploadType;
  extensions: string[];
  maxSizeMb: number;
};

export class FileTypeLimitNotFoundError extends Error {
  constructor(id: number | string) {
    super(MastersErrorMessages.FILE_TYPE_LIMIT_NOT_FOUND(id));
    this.name = "FileTypeLimitNotFoundError";
  }
}

export class FileTypeLimitValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FileTypeLimitValidationError";
  }
}

function toDto(row: typeof fileTypeLimits.$inferSelect): FileTypeLimitDto {
  return {
    id: row.id,
    fileType: row.fileType,
    extensions: EXTENSIONS_BY_FILE_UPLOAD_TYPE[row.fileType],
    maxSizeMb: row.maxSizeMb,
  };
}

export class FileTypeLimitsMasterService {
  async list(): Promise<FileTypeLimitDto[]> {
    const rows = await db.select().from(fileTypeLimits).orderBy(asc(fileTypeLimits.id));
    return rows.map(toDto);
  }

  /**
   * Limit in MB per category. Falls back to the defaults for any category with
   * no row, so uploads keep working before the seed has run.
   */
  async getLimitsMap(): Promise<FileTypeLimitsMb> {
    return withCache(
      `${FILE_TYPE_LIMITS_CACHE_PREFIX}:map`,
      MASTERS_CACHE_TTL_SECONDS,
      async () => {
        const rows = await this.list();
        const map: FileTypeLimitsMb = { ...DEFAULT_FILE_TYPE_LIMITS_MB };
        for (const r of rows) map[r.fileType] = r.maxSizeMb;
        return map;
      },
    );
  }

  async update(
    id: number,
    input: PatchFileTypeLimitInput,
    userId?: number,
  ): Promise<FileTypeLimitDto> {
    const [updated] = await db
      .update(fileTypeLimits)
      .set({
        maxSizeMb: input.maxSizeMb,
        updatedAt: formatUtcNow(),
        updatedBy: userId ?? null,
      })
      .where(eq(fileTypeLimits.id, id))
      .returning();

    if (!updated) throw new FileTypeLimitNotFoundError(id);
    return toDto(updated);
  }
}

export const fileTypeLimitsMasterService = new FileTypeLimitsMasterService();
