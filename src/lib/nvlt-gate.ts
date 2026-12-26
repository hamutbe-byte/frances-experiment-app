import { getConfiguredNvltLevels, getNvltMetadata } from "@/lib/nvlt";
import { appendQueryParams, buildStudyPathWithSession } from "@/lib/study-paths";
import type { ParticipantQuestionnaire } from "@/lib/types";

type NvltRecord = NonNullable<ParticipantQuestionnaire["nvlt"]>;

export function productionRequiresNvlt() {
  return process.env.VERCEL_ENV === "production";
}

function isCompletedRecord(nvlt: NvltRecord | undefined) {
  const expected = getConfiguredNvltLevels().flatMap(level => level.questions.map(question => ({ level: level.id, question })));
  return !!nvlt && nvlt.version === getNvltMetadata().id && nvlt.nextQuestionIndex === undefined &&
    Array.isArray(nvlt.questions) && nvlt.questions.length === expected.length && expected.every(({ level, question }, i) => {
      const row = nvlt.questions[i];
      return row?.level === level && row.order === question.order && row.durationMs > 0 && Array.isArray(row.selections) && row.selections.length === question.prompts.length;
    });
}

export function hasCompletedNvlt(questionnaire: ParticipantQuestionnaire | null | undefined) {
  return isCompletedRecord(questionnaire?.nvlt);
}

export function nvltSessionPath(studySlug: string, id: string) {
  return appendQueryParams("/nvlt", { session: id, next: buildStudyPathWithSession(studySlug, "learn/1", id) });
}

export class NvltRequiredError extends Error {
  constructor() { super("Complete and save NVLT before proceeding."); }
}

export function assertNvltCompleted(questionnaire: ParticipantQuestionnaire | null) {
  if (productionRequiresNvlt() && !hasCompletedNvlt(questionnaire)) throw new NvltRequiredError();
}

export function mergeNvltCheckpoint(previous: NvltRecord | undefined, incoming: NvltRecord): NvltRecord {
  if (!productionRequiresNvlt() && !incoming.followUp) return incoming;
  // A completed test is immutable. Retrying a final save cannot reopen it.
  if (previous && isCompletedRecord(previous)) return previous;
  const earlier = previous?.nextQuestionIndex ?? 0;
  const next = incoming.nextQuestionIndex ?? incoming.questions.length;
  if (next > earlier + 1 || incoming.questions.slice(0, next).some(row => row.durationMs <= 0)) throw new NvltRequiredError();
  if (!previous || next >= earlier) return incoming;
  return { ...incoming, nextQuestionIndex: earlier, questions: incoming.questions.map((row, i) => i < next ? row : previous.questions[i] ?? row) };
}
