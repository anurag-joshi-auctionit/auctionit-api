import { z } from "zod";
import { FileTypeLimitsValidationMessages } from "../../messages/masters/messages.js";
import { MAX_UPLOAD_SIZE_MB, MIN_UPLOAD_SIZE_MB } from "./constants.js";

export const maxSizeMbSchema = z
  .number()
  .int(FileTypeLimitsValidationMessages.MAX_SIZE_OUT_OF_RANGE)
  .min(MIN_UPLOAD_SIZE_MB, FileTypeLimitsValidationMessages.MAX_SIZE_OUT_OF_RANGE)
  .max(MAX_UPLOAD_SIZE_MB, FileTypeLimitsValidationMessages.MAX_SIZE_OUT_OF_RANGE);

export const patchFileTypeLimitSchema = z.object({
  maxSizeMb: maxSizeMbSchema,
});

export type PatchFileTypeLimitInput = z.infer<typeof patchFileTypeLimitSchema>;
