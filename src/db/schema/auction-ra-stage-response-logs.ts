import { bigserial, index, integer, pgEnum, pgTable, timestamp, varchar } from "drizzle-orm/pg-core";
import { auctionRaStageResponses } from "./auction-ra-stage-responses.js";
import { users } from "./users.js";

export const AUCTION_RA_STAGE_RESPONSE_LOG_EVENTS = [
  "reopened",
  "reopen_cancelled",
  "reopen_expired",
  "resubmitted",
] as const;
export type AuctionRaStageResponseLogEvent =
  (typeof AUCTION_RA_STAGE_RESPONSE_LOG_EVENTS)[number];
export const auctionRaStageResponseLogEventEnum = pgEnum(
  "auction_ra_stage_response_log_event",
  AUCTION_RA_STAGE_RESPONSE_LOG_EVENTS,
);

/** Audit trail of reopen / resubmit events on a stage response. */
export const auctionRaStageResponseLogs = pgTable(
  "auction_ra_stage_response_logs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey().notNull(),
    responseId: integer("response_id")
      .notNull()
      .references(() => auctionRaStageResponses.id, { onDelete: "cascade" }),
    event: auctionRaStageResponseLogEventEnum("event").notNull(),
    reason: varchar("reason", { length: 500 }),
    /** For `reopened`: the deadline set. */
    reopenUntil: timestamp("reopen_until", { withTimezone: true, mode: "string" }),
    /** The submission the response held when the event happened. */
    previousSubmittedAt: timestamp("previous_submitted_at", { withTimezone: true, mode: "string" }),
    /** Null when the bidder or the system caused the event. */
    actorUserId: integer("actor_user_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull(),
  },
  (t) => [index("auction_ra_stage_response_logs_response_id_idx").on(t.responseId)],
);
