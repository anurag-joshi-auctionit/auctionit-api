/** One RA stage, as the entry gate needs to see it. */
export type StageForEntry = {
  enabled: boolean;
  status: string;
  startsAt: string | Date | null;
  endsAt: string | Date | null;
};

/**
 * Why a stage cannot take a new bidder, or `null` when its own row says it can.
 * `notConfigured` only covers the window here — the question/lot checks that
 * share the same wording need the database, so they stay in
 * `assertStageReadyForEntry`.
 */
export type StageEntryBlock =
  | "notEnabled"
  | "closed"
  | "notPublished"
  | "notConfigured"
  | null;

/**
 * The order is load-bearing. `closed` must be tested before `notPublished`,
 * because a closed stage also fails `status !== "published"` — reporting it as
 * "not published yet" sends the admin looking for a publish action that does
 * not exist, when the fix is to push the stage's Ends At out.
 *
 * `notEnabled` wins over everything: a skipped stage keeps whatever status it
 * held when it was skipped (the lifecycle tick only touches enabled rows), so
 * its `status` must not be trusted to describe anything.
 */
export function stageEntryStatusBlock(stage: StageForEntry): StageEntryBlock {
  if (!stage.enabled) return "notEnabled";
  if (stage.status === "closed") return "closed";
  if (stage.status !== "published") return "notPublished";
  if (!stage.startsAt || !stage.endsAt) return "notConfigured";
  return null;
}
