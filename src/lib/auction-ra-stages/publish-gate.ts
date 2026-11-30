/** One enabled RA stage, as the publish gate needs to see it. */
export type EnabledStageForPublish = {
  id: number;
  stageKey: string;
  startsAt: string | Date | null;
  endsAt: string | Date | null;
};

/**
 * RA stages are optional: an auction that skips all three publishes fine, so an
 * empty `enabledStages` passes. An enabled stage, though, must be fully set up —
 * a start/end window, plus at least one question for RFI/RFP (RFQ has no
 * Questions step, its line-item quotes come from the auction's lots).
 */
export function areEnabledRaStagesPublishReady(
  enabledStages: EnabledStageForPublish[],
  questionCountByStageId: Map<number, number>,
): boolean {
  return enabledStages.every((stage) => {
    if (!stage.startsAt || !stage.endsAt) return false;
    if (stage.stageKey === "rfq") return true;
    return (questionCountByStageId.get(stage.id) ?? 0) > 0;
  });
}

/** Ids of the enabled stages that carry a question set (everything but RFQ). */
export function questionBearingStageIds(
  enabledStages: EnabledStageForPublish[],
): number[] {
  return enabledStages.filter((s) => s.stageKey !== "rfq").map((s) => s.id);
}
