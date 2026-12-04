import {
  bigserial,
  boolean,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { bidders } from "./bidders.js";
import { auctionRaStageQuestions, auctionRaStages } from "./auction-ra-stages.js";
import { auctionLots } from "./auction-lots.js";
import { users } from "./users.js";

export const AUCTION_RA_STAGE_RESPONSE_STATUSES = ["invited", "draft", "submitted"] as const;
export type AuctionRaStageResponseStatus =
  (typeof AUCTION_RA_STAGE_RESPONSE_STATUSES)[number];
export const auctionRaStageResponseStatusEnum = pgEnum(
  "auction_ra_stage_response_status",
  AUCTION_RA_STAGE_RESPONSE_STATUSES,
);

/**
 * A single stored file behind a `file_upload` answer.
 *
 * While the response is a draft the object lives under the stage's `…/draft/`
 * prefix keyed by the bidder's own (sanitised) filename; on submit it is copied
 * to the live prefix under a UUID name. `originalFileName` is what every UI
 * displays, so the bidder always sees the name they picked.
 */
export type AuctionRaStageAnswerFileRef = {
  s3Key: string;
  /** Storage name: `<uuid>.<ext>` when live, the bidder's own name while draft. */
  fileName: string;
  /** The bidder's filename as uploaded. Absent on rows written before this field existed. */
  originalFileName?: string;
  /**
   * Size of the stored object, recorded at upload. Absent on legacy rows.
   * Nothing renders it today, but it cannot be recovered after the fact, so it
   * is captured rather than discarded.
   */
  sizeBytes?: number;
};

/**
 * One bidder's response within one stage. `isShortlisted` is informational
 * only — it does not read or write `auction_lot_bidder_maps`; attaching a
 * bidder to the auction stays a fully manual, unrelated action in the
 * existing Attach Bidders tab.
 *
 * There is exactly one row per (stage, bidder) whatever the status: the
 * draft/submitted split lives in the answer tables below, not here, because
 * the invite and shortlist columns must survive promotion untouched.
 */
export const auctionRaStageResponses = pgTable(
  "auction_ra_stage_responses",
  {
    id: bigserial("id", { mode: "number" }).primaryKey().notNull(),
    auctionRaStageId: integer("auction_ra_stage_id")
      .notNull()
      .references(() => auctionRaStages.id),
    bidderId: integer("bidder_id")
      .notNull()
      .references(() => bidders.id),
    status: auctionRaStageResponseStatusEnum("status").notNull().default("invited"),
    submittedAt: timestamp("submitted_at", { withTimezone: true, mode: "string" }),
    /** Null = pending review. Informational only — see module docstring. */
    isShortlisted: boolean("is_shortlisted"),
    rejectionReason: varchar("rejection_reason", { length: 500 }),
    decidedBy: integer("decided_by").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true, mode: "string" }),
    /**
     * Admin reopen of a submitted response. While `reopenUntil` is in the future
     * and the status is `draft`, the bidder may edit and resubmit even though the
     * stage window has closed. The last submitted answers stay in the live tables
     * the whole time, so cancelling or letting the deadline lapse just flips the
     * status back to `submitted`.
     */
    reopenedAt: timestamp("reopened_at", { withTimezone: true, mode: "string" }),
    reopenedBy: integer("reopened_by").references(() => users.id),
    reopenReason: varchar("reopen_reason", { length: 500 }),
    reopenUntil: timestamp("reopen_until", { withTimezone: true, mode: "string" }),
    reopenCount: integer("reopen_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }),
  },
  (t) => [
    uniqueIndex("auction_ra_stage_responses_stage_bidder_uidx").on(
      t.auctionRaStageId,
      t.bidderId,
    ),
  ],
);

/** Submitted answers. Nothing is written here until the bidder submits. */
export const auctionRaStageAnswers = pgTable(
  "auction_ra_stage_answers",
  {
    id: bigserial("id", { mode: "number" }).primaryKey().notNull(),
    responseId: integer("response_id")
      .notNull()
      .references(() => auctionRaStageResponses.id, { onDelete: "cascade" }),
    stageQuestionId: integer("stage_question_id")
      .notNull()
      .references(() => auctionRaStageQuestions.id),
    /** short_text / long_text / number / date answers. */
    valueText: text("value_text"),
    /** single_choice / multiple_choice answers. */
    valueChoices: text("value_choices").array(),
    /** file_upload answers — R2 keys stored directly, no indirection through the files table. */
    fileRefs: jsonb("file_refs").$type<AuctionRaStageAnswerFileRef[] | null>(),
  },
  (t) => [
    uniqueIndex("auction_ra_stage_answers_response_question_uidx").on(
      t.responseId,
      t.stageQuestionId,
    ),
  ],
);

/**
 * Staged answers for a response the bidder has saved but not submitted. Column
 * for column identical to `auction_ra_stage_answers`; rows move across on
 * submit and are deleted from here in the same transaction.
 */
export const auctionRaStageAnswersDraft = pgTable(
  "auction_ra_stage_answers_draft",
  {
    id: bigserial("id", { mode: "number" }).primaryKey().notNull(),
    responseId: integer("response_id")
      .notNull()
      .references(() => auctionRaStageResponses.id, { onDelete: "cascade" }),
    stageQuestionId: integer("stage_question_id")
      .notNull()
      .references(() => auctionRaStageQuestions.id),
    valueText: text("value_text"),
    valueChoices: text("value_choices").array(),
    fileRefs: jsonb("file_refs").$type<AuctionRaStageAnswerFileRef[] | null>(),
  },
  (t) => [
    uniqueIndex("auction_ra_stage_answers_draft_response_question_uidx").on(
      t.responseId,
      t.stageQuestionId,
    ),
  ],
);

/** RFQ lot-level quote submitted by the bidder. */
export const auctionRaStageLotQuotes = pgTable(
  "auction_ra_stage_lot_quotes",
  {
    id: bigserial("id", { mode: "number" }).primaryKey().notNull(),
    responseId: integer("response_id")
      .notNull()
      .references(() => auctionRaStageResponses.id, { onDelete: "cascade" }),
    lotId: integer("lot_id")
      .notNull()
      .references(() => auctionLots.id),
    amount: numeric("amount", { precision: 18, scale: 2 }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }),
  },
  (t) => [
    uniqueIndex("auction_ra_stage_lot_quotes_response_lot_uidx").on(t.responseId, t.lotId),
  ],
);

/** Staged RFQ lot quotes — the draft twin of `auction_ra_stage_lot_quotes`. */
export const auctionRaStageLotQuotesDraft = pgTable(
  "auction_ra_stage_lot_quotes_draft",
  {
    id: bigserial("id", { mode: "number" }).primaryKey().notNull(),
    responseId: integer("response_id")
      .notNull()
      .references(() => auctionRaStageResponses.id, { onDelete: "cascade" }),
    lotId: integer("lot_id")
      .notNull()
      .references(() => auctionLots.id),
    amount: numeric("amount", { precision: 18, scale: 2 }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }),
  },
  (t) => [
    uniqueIndex("auction_ra_stage_lot_quotes_draft_response_lot_uidx").on(
      t.responseId,
      t.lotId,
    ),
  ],
);
