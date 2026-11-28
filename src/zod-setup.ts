/**
 * Restores zod 3's default message wording under zod 4.
 *
 * Side-effect module: import once, as early as possible.
 *
 * zod 4 rewrote its built-in messages into developer-facing phrasing -
 * "Required" became "Invalid input: expected string, received undefined", and
 * "Number must be greater than or equal to 1" became "Too small: expected
 * number to be >=1". Those strings are not internal: they travel to the
 * browser in `fieldErrors` and get rendered under the offending input. The
 * migration measured 1268 such changes, so without this the zod 4 upgrade
 * would silently degrade user-facing copy on every field that has no explicit
 * message.
 *
 * The real fix for any individual field is an explicit message from
 * src/messages/<domain>/messages.ts, per AGENTS.md. This map exists so the
 * fields that currently lack one keep the copy they had.
 */
import { z } from "zod";

/** v3's `received` discriminator for a value. */
function receivedOf(input: unknown): string {
  if (input === null) return "null";
  if (input === undefined) return "undefined";
  if (typeof input === "number" && Number.isNaN(input)) return "nan";
  if (Array.isArray(input)) return "array";
  return typeof input;
}

const quote = (v: unknown) => `'${String(v)}'`;

export function installZodErrorMap(): void {
  z.config({
    customError: (iss: any): string | undefined => {
      switch (iss.code) {
        case "invalid_type": {
          // v3 reported a bare "Required" for a missing value, which is the
          // single most user-visible default in the whole surface.
          if (iss.input === undefined) return "Required";
          // v4 reports a record's expected type as "record"; v3 said "object".
          const expected = iss.expected === "record" ? "object" : iss.expected;
          return `Expected ${expected}, received ${receivedOf(iss.input)}`;
        }
        case "too_small": {
          const { origin, minimum, inclusive } = iss;
          if (origin === "number") {
            return inclusive
              ? `Number must be greater than or equal to ${minimum}`
              : `Number must be greater than ${minimum}`;
          }
          if (origin === "string") {
            return inclusive
              ? `String must contain at least ${minimum} character(s)`
              : `String must contain over ${minimum} character(s)`;
          }
          if (origin === "array") {
            return inclusive
              ? `Array must contain at least ${minimum} element(s)`
              : `Array must contain more than ${minimum} element(s)`;
          }
          return undefined;
        }
        case "too_big": {
          const { origin, maximum, inclusive } = iss;
          if (origin === "number") {
            return inclusive
              ? `Number must be less than or equal to ${maximum}`
              : `Number must be less than ${maximum}`;
          }
          if (origin === "string") {
            return inclusive
              ? `String must contain at most ${maximum} character(s)`
              : `String must contain under ${maximum} character(s)`;
          }
          if (origin === "array") {
            return inclusive
              ? `Array must contain at most ${maximum} element(s)`
              : `Array must contain less than ${maximum} element(s)`;
          }
          return undefined;
        }
        case "invalid_value": {
          // v4 folds v3's invalid_enum_value and the enum flavour of
          // invalid_type into one code; v3 phrased them differently depending
          // on whether the input was a string or the wrong type entirely.
          const opts = (iss.values ?? []).map(quote).join(" | ");
          if (!opts) return undefined;
          // A missing enum value was a bare "Required" in v3, same as any
          // other missing field.
          if (iss.input === undefined) return "Required";
          return typeof iss.input === "string"
            ? `Invalid enum value. Expected ${opts}, received '${iss.input}'`
            : `Expected ${opts}, received ${receivedOf(iss.input)}`;
        }
        case "invalid_format":
          // v3 used a bare "Invalid" for a failed regex.
          return iss.format === "regex" ? "Invalid" : undefined;
        default:
          return undefined;
      }
    },
  });
}
