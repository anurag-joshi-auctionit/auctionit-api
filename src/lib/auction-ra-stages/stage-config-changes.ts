import {
  AUCTION_RA_STAGE_KEYS,
  type AuctionRaStageKey,
} from "../../db/schema/question-templates.js";

export type StageEnabledFlag = {
  stageKey: AuctionRaStageKey;
  enabled: boolean;
};

/**
 * Stages whose enabled flag actually moves.
 *
 * Compared over the whole key space rather than over the stored rows, so a
 * stage with no row yet — a forward auction being switched to reverse — reads
 * as disabled rather than missing. The settings sheet posts all three keys on
 * every save, so without this an untouched resend looked like a change.
 */
export function diffStageEnabledFlags(
  rows: ReadonlyArray<{ stageKey: AuctionRaStageKey; enabled: boolean }>,
  enabledKeys: ReadonlyArray<AuctionRaStageKey>,
): StageEnabledFlag[] {
  const stored = new Map(rows.map((r) => [r.stageKey, r.enabled]));
  const wanted = new Set(enabledKeys);

  const changes: StageEnabledFlag[] = [];
  for (const stageKey of AUCTION_RA_STAGE_KEYS) {
    const enabled = wanted.has(stageKey);
    if ((stored.get(stageKey) ?? false) !== enabled) {
      changes.push({ stageKey, enabled });
    }
  }
  return changes;
}
