import {
  FILE_UPLOAD_TYPES,
  type FileUploadType,
} from "../../db/schema/question-templates.js";
import { EXTENSIONS_BY_FILE_UPLOAD_TYPE } from "../auction-ra-stages/r2-keys.js";
import type { FileTypeLimitsMb } from "./constants.js";

/**
 * The upload category a file extension belongs to, looking only at `allowedTypes`
 * (every category when it is empty). `null` when the extension matches none.
 */
export function fileTypeForExtension(
  extension: string,
  allowedTypes: readonly FileUploadType[],
): FileUploadType | null {
  const candidates = allowedTypes.length > 0 ? allowedTypes : FILE_UPLOAD_TYPES;
  return (
    candidates.find((t) => EXTENSIONS_BY_FILE_UPLOAD_TYPE[t].includes(extension)) ?? null
  );
}

/**
 * Effective limit for one file: the master limit for its type, optionally
 * tightened by the question's own override. An override can never exceed the
 * master.
 */
export function resolveMaxFileSizeMb(
  typeLimitMb: number,
  questionOverrideMb: number | null | undefined,
): number {
  return questionOverrideMb == null
    ? typeLimitMb
    : Math.min(typeLimitMb, questionOverrideMb);
}

/** Per-type limits for a question, with its override already applied. */
export function limitsForQuestion(
  allowedTypes: readonly FileUploadType[],
  questionOverrideMb: number | null | undefined,
  limits: FileTypeLimitsMb,
): Partial<Record<FileUploadType, number>> {
  const types = allowedTypes.length > 0 ? allowedTypes : FILE_UPLOAD_TYPES;
  return Object.fromEntries(
    types.map((t) => [t, resolveMaxFileSizeMb(limits[t], questionOverrideMb)]),
  );
}
