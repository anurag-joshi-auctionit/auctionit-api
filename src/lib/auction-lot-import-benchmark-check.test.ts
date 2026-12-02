import { describe, expect, it } from "vitest";
import { checkItemBenchmarkConflict } from "./auction-lot-import-benchmark-check.js";
import { AuctionsValidationMessages } from "../messages/auctions/messages.js";

const itemBenchmarks = new Map([
  [1, { benchmarkMaterialId: 10, benchmarkMaterialName: "Copper" }],
  [2, { benchmarkMaterialId: null, benchmarkMaterialName: null }],
]);
const comboMaterialIds = new Map([
  [100, 10],
  [101, 20],
]);
const run = (itemId: number | null, combo: number | null) =>
  checkItemBenchmarkConflict({
    itemId,
    benchmarkMaterialLocationId: combo,
    itemBenchmarks,
    comboMaterialIds,
  });

describe("checkItemBenchmarkConflict", () => {
  it("passes when materials match", () => {
    expect(run(1, 100)).toBeNull();
  });
  it("errors when materials differ", () => {
    expect(run(1, 101)).toContain(
      AuctionsValidationMessages.LOT_IMPORT_BENCHMARK_ITEM_MISMATCH,
    );
    expect(run(1, 101)).toContain("Copper");
  });
  it("passes when item has no mapped benchmark", () => {
    expect(run(2, 101)).toBeNull();
  });
  it("passes when the benchmark cell is empty or item unknown", () => {
    expect(run(1, null)).toBeNull();
    expect(run(null, 101)).toBeNull();
  });
});
