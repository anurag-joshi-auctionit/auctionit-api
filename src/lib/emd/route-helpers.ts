import type { NextFunction, Response } from "express";
import type { z } from "zod";
import { EmdValidationMessages } from "../../messages/emd/messages.js";
import {
  fieldValidationErrorBody,
  zodValidationErrorBody,
} from "../validation-error.js";
import { handleEmdError } from "./errors.js";

/** Parses a body or query; on failure writes a 400 with field errors and returns null. */
export function parseEmdInput<S extends z.ZodTypeAny>(
  schema: S,
  value: unknown,
  res: Response,
): z.infer<S> | null {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    res.status(400).json(zodValidationErrorBody(parsed.error, EmdValidationMessages.VALIDATION_FAILED));
    return null;
  }
  return parsed.data;
}

/**
 * Parses a path param; on failure writes a 400 with the schema's message.
 *
 * Emits the full envelope with an empty fieldErrors so every 400 in the API
 * has one shape. A URL segment has no corresponding form field, so there is
 * nothing to map - the client correctly surfaces `error` as a toast.
 */
export function parseEmdParam<S extends z.ZodTypeAny>(
  schema: S,
  value: unknown,
  res: Response,
): z.infer<S> | null {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    res.status(400).json(
      fieldValidationErrorBody(
        {},
        parsed.error.issues[0]?.message ?? EmdValidationMessages.VALIDATION_FAILED,
      ),
    );
    return null;
  }
  return parsed.data;
}

export function failEmd(e: unknown, res: Response, next: NextFunction): void {
  if (!handleEmdError(e, res)) next(e);
}
