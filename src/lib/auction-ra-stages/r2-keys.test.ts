import { describe, expect, it } from "vitest";
import {
  extensionsForFileUploadTypes,
  fileUploadTypeLabels,
  raStageAnswerFolder,
  raStageDraftAnswerFolder,
  raStageFileExtension,
  sanitizeRaStageFileName,
} from "./r2-keys.js";

const scope = { auctionId: 51, stageKey: "rfi" as const, bidderId: 1118 };

describe("extensionsForFileUploadTypes", () => {
  it("expands categories into the extensions they actually cover", () => {
    // Regression: these were passed through as extensions, so a .docx upload
    // for a "word" question was rejected.
    expect(extensionsForFileUploadTypes(["word"])).toEqual(["doc", "docx"]);
    expect(extensionsForFileUploadTypes(["images"])).toContain("png");
    expect(extensionsForFileUploadTypes(["excel_csv"])).toContain("xlsx");
    expect(extensionsForFileUploadTypes(["text"])).toEqual(["txt"]);
  });

  it("merges several categories without duplicates", () => {
    const result = extensionsForFileUploadTypes(["pdf", "word", "pdf"]);
    expect(result).toEqual(["pdf", "doc", "docx"]);
  });

  it("returns undefined when the question accepts anything", () => {
    expect(extensionsForFileUploadTypes([])).toBeUndefined();
  });
});

describe("fileUploadTypeLabels", () => {
  it("renders the categories for an error message", () => {
    expect(fileUploadTypeLabels(["pdf", "excel_csv"])).toBe("PDF, Excel / CSV");
  });
});

describe("sanitizeRaStageFileName", () => {
  it("keeps an ordinary name intact", () => {
    expect(sanitizeRaStageFileName("catalogue.pdf")).toBe("catalogue.pdf");
  });

  it("strips path components so the key cannot escape its folder", () => {
    expect(sanitizeRaStageFileName("../../etc/passwd")).toBe("passwd");
    expect(sanitizeRaStageFileName("C:\\docs\\quote.pdf")).toBe("quote.pdf");
  });

  it("collapses characters that are unsafe in a key", () => {
    expect(sanitizeRaStageFileName("my quote (final).pdf")).toBe(
      "my_quote_final_.pdf",
    );
    expect(sanitizeRaStageFileName("报价单.pdf")).toBe("_.pdf");
  });

  it("rejects a name with nothing usable left", () => {
    expect(() => sanitizeRaStageFileName("..")).toThrow();
    expect(() => sanitizeRaStageFileName("   ")).toThrow();
  });
});

describe("folders", () => {
  it("separates draft objects from submitted ones", () => {
    expect(raStageAnswerFolder(scope)).toBe("ra-stages/51/rfi/1118");
    expect(raStageDraftAnswerFolder(scope)).toBe("ra-stages/51/rfi/1118/draft");
  });
});

describe("raStageFileExtension", () => {
  it("lowercases and drops the dot", () => {
    expect(raStageFileExtension("Quote.PDF")).toBe("pdf");
    expect(raStageFileExtension("noext")).toBe("");
  });
});
