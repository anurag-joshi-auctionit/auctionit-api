import { AuctionsValidationMessages } from "../../messages/auctions/messages.js";

export type StoredEmdRange = {
  lotEmdId: number;
  lotDisplayOrderFrom: number;
  lotDisplayOrderTo: number;
  emd: number;
  displayOrder: number | null;
};

export type EmdRangeUpsert = {
  /** Present → update that stored range; absent → insert a new one. */
  lotEmdId?: number | null;
  displayOrder?: number | null;
  lotDisplayOrderFrom: number;
  lotDisplayOrderTo: number;
  emd: number;
};

export type EmdRangePatch = {
  upserts?: EmdRangeUpsert[];
  deletes?: number[];
};

export type NewEmdRange = {
  displayOrder: number;
  lotDisplayOrderFrom: number;
  lotDisplayOrderTo: number;
  emd: number;
};

export type EmdRangePatchPlan =
  | { ok: false; message: string }
  | {
      ok: true;
      /** Stored ranges to remove. */
      deleteIds: number[];
      /** Stored ranges whose values actually change. */
      updates: StoredEmdRange[];
      /** Brand-new ranges (ids are allocated at write time). */
      inserts: NewEmdRange[];
      /** Stored ranges that survive unchanged. */
      untouched: StoredEmdRange[];
      /** Every range after the patch (inserts have `lotEmdId: null`). */
      after: Array<Omit<StoredEmdRange, "lotEmdId"> & { lotEmdId: number | null }>;
    };

const fail = (message: string): EmdRangePatchPlan => ({ ok: false, message });

/**
 * Turns a PATCH diff into the minimal set of writes. Pure: validates ids and
 * per-row values, but not overlap/coverage/totals — callers run those on
 * `after`.
 */
export function planEmdRangePatch(
  stored: StoredEmdRange[],
  patch: EmdRangePatch,
): EmdRangePatchPlan {
  const byId = new Map(stored.map((r) => [r.lotEmdId, r]));
  const deleteIds = [...new Set(patch.deletes ?? [])];
  for (const id of deleteIds) {
    if (!byId.has(id)) {
      return fail(AuctionsValidationMessages.EMD_RANGE_NOT_FOUND);
    }
  }
  const deleting = new Set(deleteIds);

  const touchedIds = new Set<number>();
  const updatesById = new Map<number, StoredEmdRange>();
  const newRows: EmdRangeUpsert[] = [];

  for (const u of patch.upserts ?? []) {
    if (!(u.emd > 0)) {
      return fail(AuctionsValidationMessages.EMD_RANGE_AMOUNT_MUST_BE_POSITIVE);
    }
    if (u.lotDisplayOrderTo < u.lotDisplayOrderFrom) {
      return fail(AuctionsValidationMessages.EMD_RANGE_TO_GTE_FROM);
    }
    if (u.lotEmdId == null) {
      newRows.push(u);
      continue;
    }
    const current = byId.get(u.lotEmdId);
    if (!current || deleting.has(u.lotEmdId) || touchedIds.has(u.lotEmdId)) {
      return fail(AuctionsValidationMessages.EMD_RANGE_NOT_FOUND);
    }
    touchedIds.add(u.lotEmdId);
    const next: StoredEmdRange = {
      lotEmdId: current.lotEmdId,
      lotDisplayOrderFrom: u.lotDisplayOrderFrom,
      lotDisplayOrderTo: u.lotDisplayOrderTo,
      emd: u.emd,
      displayOrder: u.displayOrder ?? current.displayOrder,
    };
    const changed =
      next.lotDisplayOrderFrom !== current.lotDisplayOrderFrom ||
      next.lotDisplayOrderTo !== current.lotDisplayOrderTo ||
      next.emd !== current.emd ||
      next.displayOrder !== current.displayOrder;
    if (changed) updatesById.set(current.lotEmdId, next);
  }

  const survivors = stored.filter((r) => !deleting.has(r.lotEmdId));
  let nextDisplayOrder =
    Math.max(
      0,
      ...survivors.map((r) => r.displayOrder ?? 0),
      ...[...updatesById.values()].map((r) => r.displayOrder ?? 0),
      ...newRows.map((r) => r.displayOrder ?? 0),
    ) + 1;
  const inserts: NewEmdRange[] = newRows.map((r) => ({
    displayOrder: r.displayOrder ?? nextDisplayOrder++,
    lotDisplayOrderFrom: r.lotDisplayOrderFrom,
    lotDisplayOrderTo: r.lotDisplayOrderTo,
    emd: r.emd,
  }));

  const untouched = survivors.filter((r) => !updatesById.has(r.lotEmdId));
  const updates = [...updatesById.values()];
  const after = [
    ...untouched.map((r) => ({ ...r })),
    ...updates.map((r) => ({ ...r })),
    ...inserts.map((r) => ({ ...r, lotEmdId: null as number | null })),
  ];

  return { ok: true, deleteIds, updates, inserts, untouched, after };
}
