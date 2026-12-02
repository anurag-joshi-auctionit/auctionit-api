import { patchFileTypeLimitSchema } from "../../../lib/file-type-limits/schemas.js";
import { ErrorBody, IdParam, ValidationErrorBody } from "../../common.js";
import { documentRouter } from "../../define.js";
import {
  MasterFileTypeLimit,
  MasterFileTypeLimitList,
} from "../../responses/masters/file-type-limits.js";

// Docs for src/routes/masters/file-type-limits.ts — see docs/api/README.md.
const r = documentRouter("/masters/file-type-limits");

r.get("/", {
  summary: "List file type limits",
  description:
    "Max upload size (MB) per upload category (pdf, video, ...), wrapped in `{ items }`. Rows are fixed; only the size is editable.",
  responses: { 200: MasterFileTypeLimitList },
});

r.patch("/:id", {
  summary: "Update file type limit",
  params: IdParam,
  body: patchFileTypeLimitSchema,
  responses: {
    200: MasterFileTypeLimit,
    400: { description: "Invalid id, or size outside 1-100 MB.", schema: ValidationErrorBody },
    404: { description: "File type not found.", schema: ErrorBody },
  },
});
