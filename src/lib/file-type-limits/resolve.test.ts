import { describe, expect, it } from "vitest";
import { DEFAULT_FILE_TYPE_LIMITS_MB } from "./constants.js";
import {
  fileTypeForExtension,
  capAboveMasterCeiling,
  limitsForQuestion,
  resolveMaxFileSizeMb,
} from "./resolve.js";
import { patchFileTypeLimitSchema } from "./schemas.js";

describe("patchFileTypeLimitSchema", () => {
  it.each([0, 101, 1.5, -3])("rejects %s", (n) => {
    expect(patchFileTypeLimitSchema.safeParse({ maxSizeMb: n }).success).toBe(false);
  });
  it.each([1, 50, 100])("accepts %s", (n) => {
    expect(patchFileTypeLimitSchema.safeParse({ maxSizeMb: n }).success).toBe(true);
  });
});

describe("fileTypeForExtension", () => {
  it("maps within the allowed types only", () => {
    expect(fileTypeForExtension("mp4", ["video", "pdf"])).toBe("video");
    expect(fileTypeForExtension("mp4", ["pdf"])).toBeNull();
  });
  it("searches every category when none are restricted", () => {
    expect(fileTypeForExtension("docx", [])).toBe("word");
    expect(fileTypeForExtension("exe", [])).toBeNull();
  });
});

describe("resolveMaxFileSizeMb", () => {
  it("uses the type limit without an override", () => {
    expect(resolveMaxFileSizeMb(10, null)).toBe(10);
  });
  it("lets an override tighten but never exceed the master", () => {
    expect(resolveMaxFileSizeMb(10, 5)).toBe(5);
    expect(resolveMaxFileSizeMb(10, 50)).toBe(10);
  });
});

describe("limitsForQuestion", () => {
  it("applies the override per allowed type", () => {
    expect(limitsForQuestion(["pdf", "video"], 20, DEFAULT_FILE_TYPE_LIMITS_MB)).toEqual({
      pdf: 10,
      video: 20,
    });
  });
});

describe("capAboveMasterCeiling", () => {
  it("flags a cap above the only allowed type's limit", () => {
    expect(capAboveMasterCeiling(["images"], 30, DEFAULT_FILE_TYPE_LIMITS_MB)).toBe(10);
  });
  it("allows no cap, or one within the largest allowed limit", () => {
    expect(capAboveMasterCeiling(["images"], null, DEFAULT_FILE_TYPE_LIMITS_MB)).toBeNull();
    expect(capAboveMasterCeiling(["pdf", "video"], 50, DEFAULT_FILE_TYPE_LIMITS_MB)).toBeNull();
  });
});
