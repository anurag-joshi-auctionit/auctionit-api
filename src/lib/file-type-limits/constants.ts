import type { FileUploadType } from "../../db/schema/question-templates.js";

/** Admin-configurable per-file-type upload limit bounds, in MB. */
export const MIN_UPLOAD_SIZE_MB = 1;
export const MAX_UPLOAD_SIZE_MB = 100;

/**
 * Used to seed the master, and as a fallback when a row is missing so uploads
 * keep working before the seed has run.
 */
export const DEFAULT_FILE_TYPE_LIMITS_MB: Record<FileUploadType, number> = {
  pdf: 10,
  word: 10,
  excel_csv: 10,
  images: 10,
  video: 100,
  zip: 50,
  text: 5,
};

export type FileTypeLimitsMb = Record<FileUploadType, number>;
