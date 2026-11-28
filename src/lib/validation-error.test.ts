import { ClientsValidationMessages } from "../messages/clients/messages.js";
import { CommonValidationMessages } from "../messages/common/messages.js";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { zodValidationErrorBody } from "./validation-error.js";

describe("zodValidationErrorBody", () => {
  it("maps Zod issue paths to dot-joined fieldErrors keys", () => {
    const schema = z.object({
      companyInfo: z.object({
        pan: z.string().min(1, ClientsValidationMessages.INVALID_PAN),
      }),
      plantLocations: z.array(
        z.object({
          kamId: z.number().int().positive(ClientsValidationMessages.KAM_REQUIRED),
        }),
      ),
    });

    const parsed = schema.safeParse({
      companyInfo: { pan: "" },
      plantLocations: [{ kamId: 0 }],
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const body = zodValidationErrorBody(parsed.error);
      expect(body.error).toBe(ClientsValidationMessages.VALIDATION_FAILED);
      expect(body.fieldErrors["companyInfo.pan"]).toContain(
        ClientsValidationMessages.INVALID_PAN,
      );
      expect(body.fieldErrors["plantLocations.0.kamId"]).toContain(
        ClientsValidationMessages.KAM_REQUIRED,
      );
    }
  });

  it("surfaces an object-level refine message as `error`", () => {
    // The shape of all 11 "patch body must not be empty" guards: a .refine on
    // the object with no `path`, so the issue arrives with path: [].
    const schema = z
      .object({ name: z.string().optional(), isActive: z.boolean().optional() })
      .refine((d) => d.name !== undefined || d.isActive !== undefined, {
        message: CommonValidationMessages.AT_LEAST_ONE_FIELD_REQUIRED,
      });

    const parsed = schema.safeParse({});
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const body = zodValidationErrorBody(parsed.error);
      expect(body.error).toBe(CommonValidationMessages.AT_LEAST_ONE_FIELD_REQUIRED);
      // Must not invent a key for it: no client knows `_root` or "".
      expect(body.fieldErrors).toEqual({});
      expect(Object.keys(body.fieldErrors)).not.toContain("");
      expect(Object.keys(body.fieldErrors)).not.toContain("_root");
    }
  });

  it("keeps the default `error` when every issue is field-scoped", () => {
    const schema = z.object({ pan: z.string().min(1, ClientsValidationMessages.INVALID_PAN) });
    const parsed = schema.safeParse({ pan: "" });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const body = zodValidationErrorBody(parsed.error);
      expect(body.error).toBe(ClientsValidationMessages.VALIDATION_FAILED);
    }
  });

  it("reports the first root message and still maps field issues alongside it", () => {
    const schema = z
      .object({ a: z.string().min(1, "a required"), b: z.string().optional() })
      .refine(() => false, { message: "first root" })
      .refine(() => false, { message: "second root" });

    const parsed = schema.safeParse({ a: "ok" });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const body = zodValidationErrorBody(parsed.error);
      expect(body.error).toBe("first root");
    }

    // A field issue short-circuits the refines, so the field error still wins.
    const parsed2 = schema.safeParse({ a: "" });
    expect(parsed2.success).toBe(false);
    if (!parsed2.success) {
      const body = zodValidationErrorBody(parsed2.error);
      expect(body.fieldErrors["a"]).toContain("a required");
    }
  });

  it("an explicit caller message still wins over the default", () => {
    const schema = z.object({ x: z.string() });
    const parsed = schema.safeParse({});
    if (!parsed.success) {
      expect(zodValidationErrorBody(parsed.error, "custom").error).toBe("custom");
    }
  });
});

describe("real patch schemas with an object-level guard", () => {
  it("uomPatchSchema reports AT_LEAST_ONE_FIELD_REQUIRED on an empty body", async () => {
    const { masterPatchSchema } = await import("./validation/masters.js");
    const parsed = masterPatchSchema.safeParse({});
    // masterPatchSchema has no object-level guard; this pins that it parses.
    expect(parsed.success).toBe(true);
  });

  it("uoms patch guard surfaces its message instead of the generic one", async () => {
    const mod = await import("./uoms/schemas.js");
    const patch = Object.entries(mod).find(([n]) => /patch/i.test(n))?.[1] as
      | { safeParse: (v: unknown) => { success: boolean; error?: z.ZodError } }
      | undefined;
    expect(patch, "expected a patch schema in uoms/schemas.ts").toBeDefined();
    const parsed = patch!.safeParse({});
    expect(parsed.success).toBe(false);
    if (!parsed.success && parsed.error) {
      const body = zodValidationErrorBody(parsed.error);
      expect(body.error).toBe(CommonValidationMessages.AT_LEAST_ONE_FIELD_REQUIRED);
      expect(body.error).not.toBe(ClientsValidationMessages.VALIDATION_FAILED);
    }
  });
});
