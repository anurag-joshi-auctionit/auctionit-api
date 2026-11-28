import { ClientsValidationMessages } from "../messages/clients/messages.js";
import type { z } from "zod";

export type ValidationErrorBody = {
  error: string;
  fieldErrors: Record<string, string[]>;
};

export function zodValidationErrorBody(
  error: z.ZodError,
  errorMessage: string = ClientsValidationMessages.VALIDATION_FAILED,
): ValidationErrorBody {
  const fieldErrors: Record<string, string[]> = {};
  let rootMessage: string | undefined;
  for (const issue of error.issues) {
    // An object-level .refine (no `path`) produces a root issue. Surface its
    // message as `error` instead of discarding it: the 11 "patch body must not
    // be empty" guards all live here, and dropping them left the client with a
    // generic "check the highlighted fields" and nothing highlighted.
    //
    // Deliberately NOT emitted as a `_root` or "" key in fieldErrors - no
    // client knows such a key, and applyFormApiErrors already falls back to
    // toasting `error` when nothing is mappable to a field.
    if (issue.path.length === 0) {
      rootMessage ??= issue.message;
      continue;
    }
    const key = issue.path.map(String).join(".");
    (fieldErrors[key] ??= []).push(issue.message);
  }
  return {
    error: rootMessage ?? errorMessage,
    fieldErrors,
  };
}

export function fieldValidationErrorBody(
  fieldErrors: Record<string, string[]>,
  error: string = ClientsValidationMessages.VALIDATION_FAILED,
): ValidationErrorBody {
  return { error, fieldErrors };
}
