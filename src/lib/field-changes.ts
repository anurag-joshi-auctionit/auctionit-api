import { auctionCalendarDayKey } from "../shared/lot-schedule.js";
import { parseTimeOfDayString } from "../shared/time-of-day.js";

/**
 * Change detection for patch bodies.
 *
 * A write rule should fire because a value *moved*, not because the client
 * happened to include the field. Forms resend everything they render, so
 * `body.x !== undefined` answers "did the form have this input?", never "did the
 * user change it?" — and gating an immutability rule on that refuses saves where
 * nothing was touched.
 *
 * Comparing raw is not enough either: one calendar day has three spellings
 * (IST midnight from the browser, UTC midnight in the canonical column,
 * Postgres timestamptz text on the way back), and `numeric` columns return
 * strings. So every comparison normalizes first.
 *
 * This generalizes `mergeSealedBidPatch`, which has always done exactly this for
 * the sealed-bid quartet.
 */

/** True when the two values mean the same thing for this field. */
export type SameFn<V = any> = (bodyValue: V, rowValue: V) => boolean;

function nilToNull<V>(v: V): V | null {
  return v === undefined ? null : v;
}

/** `Object.is` after collapsing `undefined` to `null`. */
export function sameScalar(a: unknown, b: unknown): boolean {
  return Object.is(nilToNull(a), nilToNull(b));
}

/**
 * Same instant regardless of spelling: Postgres `2026-11-30 18:30:00+00`
 * equals ISO `2026-11-30T18:30:00.000Z`. Unparseable values fall back to a
 * string compare so a malformed value is never silently "unchanged".
 */
export function sameInstant(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const left = nilToNull(a);
  const right = nilToNull(b);
  if (left == null || right == null) return left === right;
  const ta = Date.parse(left);
  const tb = Date.parse(right);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return left === right;
  return ta === tb;
}

/**
 * Same auction calendar day. This — not `sameInstant` — is the right test for
 * `auction_date`: the browser sends IST midnight and the column holds UTC
 * midnight, which are different instants naming the same day.
 */
export function sameCalendarDay(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const left = nilToNull(a);
  const right = nilToNull(b);
  if (left == null || right == null) return left === right;
  const ka = auctionCalendarDayKey(left);
  const kb = auctionCalendarDayKey(right);
  if (ka == null || kb == null) return left === right;
  return ka === kb;
}

/** Same clock time: `09:00` equals `09:00:00`. */
export function sameTimeOfDay(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const left = nilToNull(a);
  const right = nilToNull(b);
  if (left == null || right == null) return left === right;
  const ka = parseTimeOfDayString(left);
  const kb = parseTimeOfDayString(right);
  if (ka == null || kb == null) return left === right;
  return ka === kb;
}

/** Numeric equality across Postgres `numeric` strings and JS numbers. */
export function sameNumber(
  a: string | number | null | undefined,
  b: string | number | null | undefined,
): boolean {
  const left = nilToNull(a);
  const right = nilToNull(b);
  if (left == null || right == null) return left === right;
  const na = typeof left === "number" ? left : Number(left);
  const nb = typeof right === "number" ? right : Number(right);
  if (Number.isNaN(na) || Number.isNaN(nb)) return String(left) === String(right);
  return na === nb;
}

/**
 * Compare with null/undefined read as `fallback`. A column defaulting to NULL
 * and a form sending `0` (or `false`) mean the same thing.
 */
export function nullAs<V>(
  fallback: V,
  same: SameFn<V> = sameScalar,
): SameFn<V | null | undefined> {
  return (a, b) =>
    same((a ?? fallback) as V, (b ?? fallback) as V);
}

/** A nullable boolean column the UI renders as an always-on/off switch. */
export const sameFlag: SameFn<boolean | null | undefined> = nullAs(false);

export type FieldComparator<Row> =
  | SameFn
  | { rowKey: keyof Row; same?: SameFn };

export type ChangeComparators<Body, Row> = {
  [K in keyof Body]?: FieldComparator<Row>;
};

export type ChangeSet<K extends string> = {
  /** Present in the body AND different from the row under its comparator. */
  has(field: K): boolean;
  any(fields: readonly K[]): boolean;
  readonly fields: readonly K[];
  readonly size: number;
};

export function changeSetOf<K extends string>(fields: readonly K[]): ChangeSet<K> {
  const set = new Set<K>(fields);
  return {
    has: (field) => set.has(field),
    any: (candidates) => candidates.some((f) => set.has(f)),
    fields: [...set],
    size: set.size,
  };
}

/**
 * Keys of `body` that are present AND differ from `row`.
 *
 * An absent key is never a change; a resend of an equal value is never a
 * change. Unlisted keys fall back to `sameScalar`.
 */
export function detectChanges<Body extends object, Row extends object>(
  row: Row,
  body: Body,
  comparators: ChangeComparators<Body, Row> = {},
): ChangeSet<Extract<keyof Body, string>> {
  type K = Extract<keyof Body, string>;
  const changed: K[] = [];

  for (const key of Object.keys(body) as K[]) {
    const bodyValue = (body as Record<string, unknown>)[key];
    // Absent means "not submitted", which is never a change. Zod output omits
    // optional keys entirely, so this also covers an explicit `undefined`.
    if (bodyValue === undefined) continue;

    const spec: FieldComparator<Row> | undefined =
      comparators[key as keyof Body];
    let rowKey: string = key;
    let same: SameFn = sameScalar;
    if (typeof spec === "function") {
      same = spec;
    } else if (spec) {
      rowKey = spec.rowKey as string;
      if (spec.same) same = spec.same;
    }

    const rowValue = (row as Record<string, unknown>)[rowKey];
    if (!same(bodyValue, rowValue)) changed.push(key);
  }

  return changeSetOf(changed);
}
