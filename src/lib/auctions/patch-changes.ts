import {
  detectChanges,
  nullAs,
  sameCalendarDay,
  sameFlag,
  sameInstant,
  sameNumber,
  sameScalar,
  sameTimeOfDay,
  type ChangeComparators,
  type ChangeSet,
} from "../field-changes.js";
// Type-only: keeps this module out of the zod schema-rule scan.
import type { PatchAuctionBody } from "./schemas.js";

/** The persisted columns a patch is compared against. */
export type AuctionPatchRow = {
  auctionNumber: string | null;
  auctionType: string | null;
  consolidatedEmdAmount: string | null;
  auctionDate: string;
  publishedAt: string | null;
  noBidExtensionInterval: number | null;
  noBidExtensionCountMax: number | null;
  isNoBidExtension: boolean | null;
  isStartBidPricePlusIncrement: boolean | null;
  isSealedBid: boolean;
  sealedBidDate: string | null;
  sealedBidStartTime: string | null;
  sealedBidEndTime: string | null;
  ipAddressRestrictionEnabled: boolean | null;
  isRankBased: boolean;
};

export type AuctionPatchField = Extract<keyof PatchAuctionBody, string>;

/**
 * Why each field needs more than `!==`:
 * - `auctionDate` / `sealedBidDate` carry a calendar day written three ways
 *   (IST midnight from the browser, UTC midnight canonically, Postgres text on
 *   read), so only the day may be compared.
 * - `publishedAt` is a real instant, spelled two ways.
 * - sealed times gain `:ss` from the `time` column.
 * - `consolidatedEmdAmount` comes back as `numeric` text.
 * - the no-bid trio defaults to NULL but the form always sends 0 / false.
 * - `auctionNumber` is stored prefixed and sent stripped, so it is only
 *   comparable after `resolveAuctionNumber`.
 */
export const AUCTION_PATCH_COMPARATORS: ChangeComparators<
  PatchAuctionBody,
  AuctionPatchRow
> = {
  auctionNumber: sameScalar,
  auctionType: sameScalar,
  consolidatedEmdAmount: sameNumber,
  auctionDate: sameCalendarDay,
  publishedAt: sameInstant,
  noBidExtensionInterval: nullAs(0, sameNumber),
  noBidExtensionCountMax: nullAs(0, sameNumber),
  isNoBidExtension: sameFlag,
  isStartBidPricePlusIncrement: sameFlag,
  isSealedBid: sameScalar,
  sealedBidDate: sameCalendarDay,
  sealedBidStartTime: sameTimeOfDay,
  sealedBidEndTime: sameTimeOfDay,
  ipAddressRestrictionEnabled: sameFlag,
  isRankBased: sameScalar,
};

/**
 * Settings fields with no other status-aware rule of their own — refused once
 * the auction is closed.
 *
 * `auctionDate` is deliberately absent: rescheduling a closed auction is how it
 * gets republished (see the closed→published branch in `auctionsService.update`),
 * so gating the date here would make that unreachable. The sealed-bid quartet is
 * absent too — it has its own `windowLocked` gate in `mergeSealedBidPatch`.
 */
export const AUCTION_SETTINGS_GATED_FIELDS: readonly AuctionPatchField[] = [
  "auctionNumber",
  "auctionType",
  "publishedAt",
  "noBidExtensionInterval",
  "noBidExtensionCountMax",
  "isNoBidExtension",
  "isStartBidPricePlusIncrement",
  "ipAddressRestrictionEnabled",
  "isRankBased",
];

/** The no-bid settings are merged as a unit and re-synced onto lots together. */
export const NO_BID_EXTENSION_FIELDS: readonly AuctionPatchField[] = [
  "noBidExtensionInterval",
  "noBidExtensionCountMax",
  "isNoBidExtension",
];

export function detectAuctionPatchChanges(
  row: AuctionPatchRow,
  /** `auctionNumber` must already be prefix-resolved to be comparable. */
  body: PatchAuctionBody,
): ChangeSet<AuctionPatchField> {
  return detectChanges(row, body, AUCTION_PATCH_COMPARATORS);
}
