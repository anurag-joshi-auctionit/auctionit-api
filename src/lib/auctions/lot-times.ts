import { sql, type SQL } from "drizzle-orm";
import type { db } from "../../db/index.js";
import { auctionLots } from "../../db/schema/auction-lots.js";
import {
  auctionCalendarYmd,
  parseLotDateTimeOnAuctionDate,
} from "../../shared/lot-schedule.js";

/**
 * Lot start/end are stored as absolute instants (`auction_lots.starts_at` /
 * `ends_at`, timestamptz). The admin UI and the import/export templates still
 * speak time-of-day ("HH:mm[:ss]", IST), so this module is the one place that
 * converts between the two.
 */

/** IST wall-clock "HH:mm:ss" of a timestamptz column/expression, or null. */
export function istTimeOfDaySql(col: SQL | { name: string } | unknown): SQL<string | null> {
  return sql<string | null>`to_char(${col} AT TIME ZONE 'Asia/Kolkata', 'HH24:MI:SS')`;
}

/** `auction_lots.starts_at` as IST "HH:mm:ss" (the lot API's `lotStartTime`). */
export const lotStartTimeSql = istTimeOfDaySql(auctionLots.startsAt);
/** `auction_lots.ends_at` as IST "HH:mm:ss" (the lot API's `lotEndTime`). */
export const lotEndTimeSql = istTimeOfDaySql(auctionLots.endsAt);

/** IST wall-clock "YYYY-MM-DDTHH:mm:ss" of a timestamptz — the form `status.ts` parses. */
export function istWallTimestampSql(col: unknown): SQL<string | null> {
  return sql<string | null>`to_char(${col} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24:MI:SS')`;
}
export const lotStartsAtSql = istWallTimestampSql(auctionLots.startsAt);
export const lotEndsAtSql = istWallTimestampSql(auctionLots.endsAt);

/**
 * Combine the auction's calendar day with a time-of-day string into the ISO
 * instant to store in `starts_at` / `ends_at`. Null when the time is blank or
 * either input is unparseable.
 */
export function lotTimeToIso(
  timeOfDay: string | null | undefined,
  auctionDate: string | null | undefined,
): string | null {
  if (timeOfDay == null || timeOfDay.trim() === "" || !auctionDate) return null;
  return parseLotDateTimeOnAuctionDate(timeOfDay, auctionDate)?.toISOString() ?? null;
}

/** IST "HH:mm" (minute precision) of an instant — the form pickers' resolution. */
export function istHm(value: string | null | undefined): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const h = parts.find((p) => p.type === "hour")?.value;
  const m = parts.find((p) => p.type === "minute")?.value;
  return h && m ? `${h}:${m}` : null;
}

/** True when the submitted "HH:mm[:ss]" differs (to the minute) from the stored instant's IST time. */
export function lotTimeChanged(
  submitted: string | null | undefined,
  storedInstant: string | null | undefined,
): boolean {
  const next = (submitted ?? "").trim().substring(0, 5);
  const prev = istHm(storedInstant) ?? "";
  return next !== prev;
}

/**
 * Move an auction's lots to a new auction date, keeping each lot's IST time of
 * day (and any spill past midnight). Call whenever `auctions.auction_date` is
 * changed; `onlyLotIds` limits the shift for flows that move a subset.
 */
export async function shiftAuctionLotsToDate(
  tx: Pick<typeof db, "execute">,
  auctionId: number,
  oldAuctionDate: string,
  newAuctionDate: string,
  opts?: { onlyLotIds?: number[] },
): Promise<void> {
  const from = auctionCalendarYmd(oldAuctionDate);
  const to = auctionCalendarYmd(newAuctionDate);
  if (!from || !to) return;
  const days = Math.round(
    (Date.UTC(to.year, to.month - 1, to.day) -
      Date.UTC(from.year, from.month - 1, from.day)) /
      86_400_000,
  );
  if (days === 0) return;
  const scope =
    opts?.onlyLotIds && opts.onlyLotIds.length > 0
      ? sql` AND l.id IN (${sql.join(opts.onlyLotIds.map((id) => sql`${id}`), sql`, `)})`
      : sql``;
  await tx.execute(sql`
    UPDATE auction_lots l
    SET starts_at = l.starts_at + make_interval(days => ${days}),
        ends_at = l.ends_at + make_interval(days => ${days}),
        live_rev = l.live_rev + 1,
        updated_at = now()
    WHERE l.auction_id = ${auctionId}${scope}
  `);
}
