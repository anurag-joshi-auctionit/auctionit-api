import { describe, expect, it } from "vitest";
import {
  existingFileRefsByQuestionId,
  keysUnderPrefix,
  mergeFileRefs,
  supersededKeys,
  type FileRefsByQuestionId,
} from "./file-refs.js";

const ref = (s3Key: string, originalFileName: string) => ({
  s3Key,
  fileName: s3Key.split("/").pop()!,
  originalFileName,
  sizeBytes: 1024,
});

const refs = (entries: [string, ReturnType<typeof ref>[]][]): FileRefsByQuestionId =>
  new Map(entries);

describe("existingFileRefsByQuestionId", () => {
  it("indexes stored refs by question id and skips empty answers", () => {
    const result = existingFileRefsByQuestionId([
      { stageQuestionId: 4, fileRefs: [ref("draft/catalogue.pdf", "catalogue.pdf")] },
      { stageQuestionId: 5, fileRefs: null },
      { stageQuestionId: 6, fileRefs: [] },
    ]);
    expect([...result.keys()]).toEqual(["4"]);
  });
});

describe("mergeFileRefs", () => {
  it("keeps a question's existing file when this save sends no new one", () => {
    // Regression: re-saving a draft used to drop the earlier upload entirely.
    const existing = refs([["4", [ref("draft/catalogue.pdf", "catalogue.pdf")]]]);
    const merged = mergeFileRefs(existing, new Map());
    expect(merged.get("4")?.[0]?.originalFileName).toBe("catalogue.pdf");
  });

  it("replaces a question's files when a new one is uploaded", () => {
    const existing = refs([["4", [ref("draft/old.pdf", "old.pdf")]]]);
    const fresh = refs([["4", [ref("draft/new.pdf", "new.pdf")]]]);
    const merged = mergeFileRefs(existing, fresh);
    expect(merged.get("4")).toHaveLength(1);
    expect(merged.get("4")?.[0]?.originalFileName).toBe("new.pdf");
  });

  it("carries untouched questions through alongside replaced ones", () => {
    const existing = refs([
      ["4", [ref("draft/a.pdf", "a.pdf")]],
      ["5", [ref("draft/b.zip", "b.zip")]],
    ]);
    const fresh = refs([["4", [ref("draft/c.pdf", "c.pdf")]]]);
    const merged = mergeFileRefs(existing, fresh);
    expect(merged.get("4")?.[0]?.originalFileName).toBe("c.pdf");
    expect(merged.get("5")?.[0]?.originalFileName).toBe("b.zip");
  });

  it("does not mutate the maps it is given", () => {
    const existing = refs([["4", [ref("draft/a.pdf", "a.pdf")]]]);
    mergeFileRefs(existing, refs([["5", [ref("draft/b.pdf", "b.pdf")]]]));
    expect([...existing.keys()]).toEqual(["4"]);
  });
});

describe("supersededKeys", () => {
  it("returns only the objects a new upload has displaced", () => {
    const existing = refs([
      ["4", [ref("draft/old.pdf", "old.pdf")]],
      ["5", [ref("draft/keep.zip", "keep.zip")]],
    ]);
    const fresh = refs([["4", [ref("draft/new.pdf", "new.pdf")]]]);
    expect(supersededKeys(existing, fresh)).toEqual(["draft/old.pdf"]);
  });

  it("returns nothing when a question had no previous file", () => {
    const fresh = refs([["4", [ref("draft/new.pdf", "new.pdf")]]]);
    expect(supersededKeys(new Map(), fresh)).toEqual([]);
  });
});

describe("keysUnderPrefix", () => {
  it("keeps only draft objects so live fallback files survive", () => {
    const prefix = "a/1/rfq/b/draft/";
    expect(
      keysUnderPrefix([`${prefix}x.pdf`, "a/1/rfq/b/live/uuid.pdf", `${prefix}y.pdf`], prefix),
    ).toEqual([`${prefix}x.pdf`, `${prefix}y.pdf`]);
  });
});
