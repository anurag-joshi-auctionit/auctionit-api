import { z } from "../../zod.js";

// Mirrors FileTypeLimitDto in services/masters/file-type-limits.service.ts.

export const MasterFileTypeLimit = z
  .object({
    id: z.number().int(),
    fileType: z.string(),
    extensions: z.array(z.string()),
    maxSizeMb: z.number().int().min(1).max(100),
  })
  .openapi("MasterFileTypeLimit");

export const MasterFileTypeLimitList = z
  .object({ items: z.array(MasterFileTypeLimit) })
  .openapi("MasterFileTypeLimitList", {
    description: "One row per upload category, unpaginated.",
  });
