import {
  castImportNumber,
  coerceImportCellString,
} from "../xlsx-import/coerce.js";
import {
  castImportDateTimeToIso,
  castImportTimeOfDay,
} from "../xlsx-import/date.js";

export { coerceImportCellString, castImportDateTimeToIso, castImportTimeOfDay };

export function castImportQtyToNumber(raw: unknown): number | null {
  return castImportNumber(raw);
}

export function castImportPriceToNumber(raw: unknown): number | null {
  return castImportNumber(raw);
}
