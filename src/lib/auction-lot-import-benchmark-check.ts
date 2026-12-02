import { AuctionsValidationMessages } from "../messages/auctions/messages.js";
import type { ItemBenchmarkMaterial } from "../services/auctions-pg.service.js";

/**
 * Returns an error message when the benchmark combo chosen for a lot belongs to a
 * different benchmark material than the one mapped on the item; otherwise null.
 * No conflict when either side is unset (nothing to compare).
 */
export function checkItemBenchmarkConflict(args: {
  itemId: number | null;
  benchmarkMaterialLocationId: number | null;
  itemBenchmarks: Map<number, ItemBenchmarkMaterial>;
  comboMaterialIds: Map<number, number>;
}): string | null {
  const { itemId, benchmarkMaterialLocationId } = args;
  if (itemId == null || benchmarkMaterialLocationId == null) return null;
  const item = args.itemBenchmarks.get(itemId);
  if (!item || item.benchmarkMaterialId == null) return null;
  const comboMaterialId = args.comboMaterialIds.get(benchmarkMaterialLocationId);
  if (comboMaterialId == null || comboMaterialId === item.benchmarkMaterialId) {
    return null;
  }
  return item.benchmarkMaterialName
    ? `${AuctionsValidationMessages.LOT_IMPORT_BENCHMARK_ITEM_MISMATCH} (expected: ${item.benchmarkMaterialName})`
    : AuctionsValidationMessages.LOT_IMPORT_BENCHMARK_ITEM_MISMATCH;
}
