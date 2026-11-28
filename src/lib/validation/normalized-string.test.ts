/**
 * Direct contract tests for the validation chokepoint.
 *
 * Nearly every client/bidder/user schema inherits its required-field and
 * format behaviour through these seven factories, and they are the first thing
 * the zod 3 -> 4 migration touches (requiredString uses the v3
 * required_error/invalid_type_error pair, which v4 replaces with a single
 * `error`). The oracle covers them only indirectly, via the schemas that use
 * them, so pin them here before the flip.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  EMAIL_REGEX,
  INDIAN_MOBILE_REGEX,
  nullableEmailSchema,
  nullableIndianPhoneSchema,
  nullableNormalized,
  normalizeEmailInput,
  normalizeIndianMobileInput,
  requiredEmailSchema,
  requiredIndianPhoneSchema,
  requiredNormalized,
  requiredString,
} from "./normalized-string.js";

const MSG = "required!";
const BAD = "invalid!";

describe("requiredString", () => {
  it("trims and rejects empty with the same message for missing, wrong type and blank", () => {
    const s = requiredString(MSG);
    expect(s.parse("  hi  ")).toBe("hi");
    for (const input of [undefined, null, 123, "", "   "]) {
      const r = s.safeParse(input);
      expect(r.success, `expected ${JSON.stringify(input)} to fail`).toBe(false);
      if (!r.success) expect(r.error.issues[0]!.message).toBe(MSG);
    }
  });
});

describe("requiredNormalized", () => {
  const s = requiredNormalized((v) => v.toUpperCase(), MSG, /^[A-Z]+$/, BAD);
  it("normalizes before checking the pattern", () => {
    expect(s.parse("abc")).toBe("ABC");
  });
  it("uses the required message when absent and the invalid message when malformed", () => {
    expect(s.safeParse(undefined).success).toBe(false);
    const r1 = s.safeParse(undefined);
    if (!r1.success) expect(r1.error.issues[0]!.message).toBe(MSG);
    const r2 = s.safeParse("ab1");
    expect(r2.success).toBe(false);
    if (!r2.success) expect(r2.error.issues[0]!.message).toBe(BAD);
  });
});

describe("nullableNormalized", () => {
  const s = nullableNormalized((v) => v.toUpperCase(), /^[A-Z]+$/, BAD);

  it("maps empty string and null to null", () => {
    expect(s.parse("")).toBeNull();
    expect(s.parse(null)).toBeNull();
  });

  it("normalizes a present value and rejects a malformed one", () => {
    expect(s.parse("abc")).toBe("ABC");
    expect(s.safeParse("ab1").success).toBe(false);
  });

  /**
   * QUIRK, pinned as-is: emptyToNull only rewrites "", so undefined passes
   * straight through. The output type is `string | null | undefined`, not
   * `string | null`, which is asymmetric with the null case above.
   */
  it("passes undefined through as undefined, not null", () => {
    expect(s.parse(undefined)).toBeUndefined();
  });

  /**
   * LIKELY BUG, pinned so the migration cannot change it silently.
   *
   * "" becomes null, but "   " is a validation FAILURE rather than null: the
   * union's first branch trims to "" and then fails the regex, and
   * z.literal("") does not match the untrimmed "   ". So typing spaces into an
   * optional PAN/GSTIN/phone field yields a format error instead of being
   * treated as blank. Worth fixing on its own merits - deliberately not fixed
   * here, so this commit stays behaviour-neutral.
   */
  it("fails on whitespace-only input instead of treating it as blank", () => {
    const r = s.safeParse("   ");
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]!.message).toBe(BAD);
  });
});

describe("phone factories", () => {
  it("requiredIndianPhoneSchema normalizes and validates", () => {
    const s = requiredIndianPhoneSchema(MSG, BAD);
    expect(s.parse("9876543210")).toBe("9876543210");
    expect(s.safeParse("12345").success).toBe(false);
    const r = s.safeParse(undefined);
    if (!r.success) expect(r.error.issues[0]!.message).toBe(MSG);
  });
  it("nullableIndianPhoneSchema maps blank to null", () => {
    const s = nullableIndianPhoneSchema(BAD);
    expect(s.parse("")).toBeNull();
    expect(s.parse("9876543210")).toBe("9876543210");
    expect(s.safeParse("12345").success).toBe(false);
  });
  it("normalizeIndianMobileInput strips to digits", () => {
    expect(normalizeIndianMobileInput("+91 98765-43210")).toMatch(/^\d+$/);
    expect(INDIAN_MOBILE_REGEX.test("9876543210")).toBe(true);
  });
});

describe("email factories", () => {
  it("requiredEmailSchema lowercases and enforces a max length", () => {
    const s = requiredEmailSchema(MSG, BAD, 20);
    expect(s.parse("  A@B.COM ")).toBe("a@b.com");
    expect(s.safeParse("nope").success).toBe(false);
    expect(s.safeParse(`${"x".repeat(30)}@b.com`).success).toBe(false);
    const r = s.safeParse(undefined);
    if (!r.success) expect(r.error.issues[0]!.message).toBe(MSG);
  });
  it("nullableEmailSchema maps blank to null and normalizes otherwise", () => {
    const s = nullableEmailSchema(BAD);
    expect(s.parse("")).toBeNull();
    expect(s.parse(null)).toBeNull();
    // same undefined asymmetry as nullableNormalized
    expect(s.parse(undefined)).toBeUndefined();
    expect(s.parse("A@B.COM")).toBe("a@b.com");
    expect(s.safeParse("nope").success).toBe(false);
  });
  it("normalizeEmailInput lowercases and trims", () => {
    expect(normalizeEmailInput("  A@B.COM ")).toBe("a@b.com");
  });

  /**
   * KNOWN DIVERGENCE, pinned deliberately.
   *
   * The API validates email with zod's .email(); both frontends validate with
   * EMAIL_REGEX, which is strictly more permissive. These six inputs pass in
   * the browser and are rejected by the server, so a user can clear
   * client-side validation and still get a 400.
   *
   * Not "fixed" here, because the only mechanical fix - pointing the API at
   * EMAIL_REGEX - would LOOSEN server-side validation and admit these
   * addresses into the database. Which side should move is a data-quality
   * decision, not a migration step. This test exists so the divergence cannot
   * change silently.
   */
  it("is stricter than the EMAIL_REGEX the frontends use", () => {
    const serverAccepts = (v: string) => z.string().email().safeParse(v).success;
    const clientAccepts = (v: string) => EMAIL_REGEX.test(v);
    const divergent = [
      "a@b.c",                  // single-character TLD
      "a@-b.com",               // leading hyphen in domain
      "üser@example.com",       // non-ASCII local part
      "a@[127.0.0.1]",          // IP literal
      "'quoted'@example.com",   // quoted local part
      "a@b_c.com",              // underscore in domain
    ];
    for (const v of divergent) {
      expect(clientAccepts(v), `${v} should pass EMAIL_REGEX`).toBe(true);
      expect(serverAccepts(v), `${v} should fail zod .email()`).toBe(false);
    }
    // Ordinary addresses agree on both sides.
    for (const v of ["a@b.com", "user.name+tag@example.co.uk", "UPPER@EXAMPLE.COM"]) {
      expect(clientAccepts(v)).toBe(true);
      expect(serverAccepts(v)).toBe(true);
    }
  });
});
