import { Router } from "express";
import { requireAuth, requireAnyPermission } from "../../auth/middleware.js";
import { MastersErrorMessages } from "../../messages/masters/messages.js";
import { patchFileTypeLimitSchema } from "../../lib/file-type-limits/schemas.js";
import { zodValidationErrorBody } from "../../lib/validation-error.js";
import {
  invalidateCachePrefix,
  MASTERS_CACHE_TTL_SECONDS,
  withCache,
} from "../../lib/cache.js";
import {
  FILE_TYPE_LIMITS_CACHE_PREFIX,
  FileTypeLimitNotFoundError,
  fileTypeLimitsMasterService,
} from "../../services/masters/file-type-limits.service.js";

const router = Router();
router.use(requireAuth, requireAnyPermission(["module.masters"]));

function parseId(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

router.get("/", async (_req, res, next) => {
  try {
    const items = await withCache(
      `${FILE_TYPE_LIMITS_CACHE_PREFIX}:list`,
      MASTERS_CACHE_TTL_SECONDS,
      () => fileTypeLimitsMasterService.list(),
    );
    res.json({ items });
  } catch (e) {
    next(e);
  }
});

router.patch("/:id", async (req, res, next) => {
  const id = parseId(req.params.id);
  if (id === null) {
    res.status(400).json({ error: MastersErrorMessages.INVALID_FILE_TYPE_LIMIT_ID });
    return;
  }

  const parsed = patchFileTypeLimitSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json(zodValidationErrorBody(parsed.error));
    return;
  }

  try {
    const row = await fileTypeLimitsMasterService.update(id, parsed.data, req.user?.id);
    await invalidateCachePrefix(FILE_TYPE_LIMITS_CACHE_PREFIX);
    res.json(row);
  } catch (e) {
    if (e instanceof FileTypeLimitNotFoundError) {
      res.status(404).json({ error: e.message });
      return;
    }
    next(e);
  }
});

export default router;
