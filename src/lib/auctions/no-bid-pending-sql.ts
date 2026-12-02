import { sql } from "drizzle-orm";
import { NO_BID_EXTENSION_STALENESS_GUARD_SEC } from "./no-bid-extension.js";

/**
 * True when a lot (aliased `l`, its auction `a`) is still a no-bid-extension
 * candidate right now — i.e. the next tick's `bumpNoBidLots` would keep it
 * open, directly or by dragging it along via the stagger cascade. Mirrors
 * `bumpNoBidLots`'s WHERE clause minus the stagger rank tie-break: a lot with
 * no bid that's within the window is never actually closed next tick either
 * way, so the tie-break (which specific lot is the direct bump anchor)
 * doesn't matter for "is this lot closed" callers.
 *
 * Lives in its own module (not the no-bid service) so the stagger cascade can
 * use it without a circular import: the service imports the cascade.
 *
 * Exported so every place that reports a lot as "closed" for live display —
 * not just the no-bid service's own auto-close step — agrees with the tick's
 * decision instead of racing a 2s-cadence timer with a raw timestamp
 * comparison. See live-auction.service.ts and auctions-pg.service.ts.
 */
export const NO_BID_EXTENSION_PENDING = sql`(
  l.is_active AND a.is_active AND a.status = 'published'
  AND l.is_no_bid_extension AND NOT l.is_reopened
  AND COALESCE(a.is_no_bid_extension, true)
  AND COALESCE(a.no_bid_extension_interval, 0) > 0
  AND l.no_bid_extension_count < COALESCE(a.no_bid_extension_count_max, 0)
  AND COALESCE(l.winner_user_id, 0) = 0
  AND l.bid_count = 0
  AND (l.ends_at) >= now() - make_interval(secs => ${NO_BID_EXTENSION_STALENESS_GUARD_SEC})
)`;
