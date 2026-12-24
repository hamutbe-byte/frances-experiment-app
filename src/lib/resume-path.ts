import { getStudyOrThrow } from "@/lib/study";
import { appendQueryParams, buildStudyPathWithSession } from "@/lib/study-paths";
import { hasCompletedNvlt, nvltSessionPath } from "@/lib/nvlt-gate";
import type { SessionBundle } from "@/lib/types";

export function resumePath(bundle: SessionBundle) {
  const { session, questionnaire } = bundle;
  const study = getStudyOrThrow(session.studySlug);
  const path = (phase: string) => buildStudyPathWithSession(session.studySlug, phase, session.id);
  if (session.status === "complete") return path("matching");
  if (!questionnaire) return path("start");
  if (process.env.NEXT_PUBLIC_REQUIRE_NVLT === "true" && !hasCompletedNvlt(questionnaire)) return nvltSessionPath(session.studySlug, session.id);
  if ((!questionnaire.nvlt || questionnaire.nvlt.nextQuestionIndex !== undefined) && session.status === "created") {
    return appendQueryParams("/nvlt", { session: session.id, next: path("learn/1") });
  }
  const version = study.versions.find(v => v.id === session.versionId);
  const nextTrial = version?.learningTrials.find(t => !bundle.comprehension.some(a => a.trialIndex === t.trialIndex));
  if (nextTrial) return path(`learn/${nextTrial.trialIndex}`);
  if (!["recall", "matching"].includes(session.status)) return path("distractor");
  const order = session.recallPromptOrder.length ? session.recallPromptOrder : study.recallPrompts.map(p => p.promptIndex);
  const nextPrompt = order.findIndex(p => !bundle.recall.some(a => a.promptIndex === p) || !bundle.recognition.some(a => a.promptIndex === p));
  return nextPrompt < 0 ? path("matching") : path(`recall/${nextPrompt + 1}`);
}
