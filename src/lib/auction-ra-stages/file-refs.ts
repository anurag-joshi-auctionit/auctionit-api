import type { AuctionRaStageAnswerFileRef } from "../../db/schema/auction-ra-stage-responses.js";

export type FileRefsByQuestionId = Map<string, AuctionRaStageAnswerFileRef[]>;

/** The file refs already stored against each question, keyed by question id. */
export function existingFileRefsByQuestionId(
  answerRows: {
    stageQuestionId: number;
    fileRefs: AuctionRaStageAnswerFileRef[] | null;
  }[],
): FileRefsByQuestionId {
  const byQuestionId: FileRefsByQuestionId = new Map();
  for (const row of answerRows) {
    if (row.fileRefs && row.fileRefs.length > 0) {
      byQuestionId.set(String(row.stageQuestionId), row.fileRefs);
    }
  }
  return byQuestionId;
}

/**
 * A fresh upload replaces that question's files; a question with no new upload
 * keeps what it already had. Without this a second draft save — which sends no
 * file for an untouched question — would wipe the first upload.
 */
export function mergeFileRefs(
  existing: FileRefsByQuestionId,
  fresh: FileRefsByQuestionId,
): FileRefsByQuestionId {
  const merged: FileRefsByQuestionId = new Map(existing);
  for (const [questionId, refs] of fresh) merged.set(questionId, refs);
  return merged;
}

/** Objects a fresh upload has just superseded, which nothing points at now. */
export function supersededKeys(
  existing: FileRefsByQuestionId,
  fresh: FileRefsByQuestionId,
): string[] {
  const keys: string[] = [];
  for (const questionId of fresh.keys()) {
    for (const ref of existing.get(questionId) ?? []) keys.push(ref.s3Key);
  }
  return keys;
}

/**
 * Keys that sit under `prefix`. While a response is reopened its draft refs may
 * still point at the last submission's live objects, which are the fallback and
 * must never be deleted by a draft save or a revert — only draft-prefix objects
 * belong to the working copy.
 */
export function keysUnderPrefix(keys: string[], prefix: string): string[] {
  return keys.filter((key) => key.startsWith(prefix));
}
