import { getConfiguredNvltLevels, getNvltMetadata } from "@/lib/nvlt";
import type { ParticipantQuestionnaire } from "@/lib/types";

type NvltRecord = NonNullable<ParticipantQuestionnaire["nvlt"]>;

export async function parseNvltSubmission(request: Request, followUp = false): Promise<NvltRecord | Response> {
  const rows: NvltRecord["questions"] = await request.json().catch(() => null);
  const expected = getConfiguredNvltLevels().flatMap(level => level.questions.map(question => ({ level: level.id, question })));
  const progress = new URL(request.url).searchParams.get("nextQuestionIndex");
  const nextQuestionIndex = progress === null ? expected.length : Number(progress);
  if (!Number.isInteger(nextQuestionIndex) || nextQuestionIndex < 0 || nextQuestionIndex > expected.length) return new Response("Invalid progress", { status: 400 });
  if (!Array.isArray(rows) || rows.length !== expected.length || expected.some(({ level, question }, i) => {
    const row = rows[i];
    if (!row || row.level !== level || row.order !== question.order || !Number.isSafeInteger(row.durationMs) || row.durationMs < 0 ||
        !Array.isArray(row.selections) || row.selections.length !== question.prompts.length) return true;
    const answers = row.selections.filter(value => value !== null);
    return new Set(answers).size !== answers.length || answers.some(value => !Number.isInteger(value) || value < 1 || value > question.words.length);
  })) return new Response("Invalid NVLT answers", { status: 400 });
  return { version: getNvltMetadata().id, submittedAt: new Date().toISOString(), ...(followUp ? { followUp: true } : {}),
    ...(nextQuestionIndex < expected.length ? { nextQuestionIndex } : {}), questions: rows.map(({ level, order, selections, durationMs }) => ({ level, order, selections, durationMs })) };
}
