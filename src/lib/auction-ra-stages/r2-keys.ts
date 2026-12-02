import { extname } from "node:path";
import { MAX_UPLOAD_SIZE_MB } from "../file-type-limits/constants.js";
import type {
  AuctionRaStageKey,
  FileUploadType,
} from "../../db/schema/question-templates.js";

/** Applied when a question leaves `fileUploadMaxFileSizeMb` blank. */
export const DEFAULT_MAX_FILE_SIZE_MB = 10;

/**
 * Hard ceiling on a single uploaded file, enforced by multer on the bidder
 * routes. The real per-type limit comes from the file-type-limits master and is
 * checked per file in the submission service; this is only the outer bound.
 */
export const MAX_RA_STAGE_UPLOAD_MB = MAX_UPLOAD_SIZE_MB;

/**
 * Expansion of the stored answer-type categories into real file extensions.
 * `auction_ra_stage_questions.file_upload_allowed_types` holds categories
 * (`word`, `images`, …), never extensions — kept in step with
 * `ACCEPT_BY_FILE_TYPE` in the bidder app's `question-answer-field.tsx`.
 */
export const EXTENSIONS_BY_FILE_UPLOAD_TYPE: Record<FileUploadType, string[]> = {
  pdf: ["pdf"],
  word: ["doc", "docx"],
  excel_csv: ["xls", "xlsx", "csv"],
  images: ["jpg", "jpeg", "png", "webp"],
  video: ["mp4", "mov", "avi"],
  zip: ["zip"],
  text: ["txt"],
};

/** Display labels for the categories, for "Accepted: …" copy. */
export const FILE_UPLOAD_TYPE_LABELS: Record<FileUploadType, string> = {
  pdf: "PDF",
  word: "Word",
  excel_csv: "Excel / CSV",
  images: "Images",
  video: "Video",
  zip: "ZIP",
  text: "Text",
};

/**
 * Allowed extensions for a question, or `undefined` when the question accepts
 * any file. `undefined` is what `FileUploadConfig.allowedExtensions` expects
 * for "no restriction", so this can be passed straight through.
 */
export function extensionsForFileUploadTypes(
  types: readonly FileUploadType[],
): string[] | undefined {
  if (types.length === 0) return undefined;
  const extensions = new Set<string>();
  for (const type of types) {
    for (const ext of EXTENSIONS_BY_FILE_UPLOAD_TYPE[type] ?? []) {
      extensions.add(ext);
    }
  }
  return extensions.size > 0 ? [...extensions] : undefined;
}

/** `"PDF, Word"` — for the message shown when a file is the wrong type. */
export function fileUploadTypeLabels(types: readonly FileUploadType[]): string {
  return types.map((t) => FILE_UPLOAD_TYPE_LABELS[t] ?? t).join(", ");
}

export type RaStageFileScope = {
  auctionId: number;
  stageKey: AuctionRaStageKey;
  bidderId: number;
};

/** Where a submitted answer's files live. */
export function raStageAnswerFolder(scope: RaStageFileScope): string {
  return `ra-stages/${scope.auctionId}/${scope.stageKey}/${scope.bidderId}`;
}

/**
 * Where an unsubmitted answer's files live. Separate prefix so a draft upload
 * is never mistaken for a submitted one, and so an abandoned draft can be swept
 * without touching submitted evidence.
 */
export function raStageDraftAnswerFolder(scope: RaStageFileScope): string {
  return `${raStageAnswerFolder(scope)}/draft`;
}

/**
 * Makes a bidder-supplied filename safe to use as an R2 key segment, keeping it
 * recognisable: path components are dropped and anything outside
 * `[A-Za-z0-9._-]` collapses to `_`. Throws when nothing usable survives.
 */
export function sanitizeRaStageFileName(fileName: string): string {
  const base = fileName.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    // Leading dots only: stripping underscores too would swallow the stem of a
    // fully non-ASCII name and leave the extension masquerading as one.
    .replace(/^\.+/, "")
    .slice(0, 180);
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new Error(`Invalid RA stage file name: ${fileName}`);
  }
  return cleaned;
}

/** Lowercase extension without the dot, or `""` when the name has none. */
export function raStageFileExtension(fileName: string): string {
  return extname(fileName).toLowerCase().replace(".", "");
}
