/**
 * Rules for an admin reopening a submitted stage response. Pure so the
 * decision is unit-testable without a database.
 */
export type ReopenGateInput = {
  responseStatus: "invited" | "draft" | "submitted";
  stageEnabled: boolean;
  /** True when the bidder already has a response row in the next enabled stage. */
  advancedToNextStage: boolean;
  reopenUntil: Date;
  now: Date;
};

export type ReopenGateFailure =
  | "only_submitted"
  | "stage_not_enabled"
  | "deadline_in_past"
  | "bidder_advanced";

export function checkReopenGate(input: ReopenGateInput): ReopenGateFailure | null {
  if (input.responseStatus !== "submitted") return "only_submitted";
  if (!input.stageEnabled) return "stage_not_enabled";
  if (input.reopenUntil.getTime() <= input.now.getTime()) return "deadline_in_past";
  if (input.advancedToNextStage) return "bidder_advanced";
  return null;
}

/** A reopen lets the bidder write only while the deadline has not passed. */
export function isReopenActive(
  row: { responseStatus: string; reopenedAt: string | null; reopenUntil: string | null },
  nowMs: number = Date.now(),
): boolean {
  return (
    row.responseStatus === "draft" &&
    row.reopenedAt != null &&
    row.reopenUntil != null &&
    new Date(row.reopenUntil).getTime() > nowMs
  );
}
