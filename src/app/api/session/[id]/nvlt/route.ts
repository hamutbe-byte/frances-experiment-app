import { ownsSession } from "@/lib/session-access";
import { NvltRequiredError } from "@/lib/nvlt-gate";
import { getConfiguredNvltLevels, getNvltMetadata } from "@/lib/nvlt";
import { saveNvlt } from "@/lib/store";
import type { ParticipantQuestionnaire } from "@/lib/types";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!ownsSession(request, id)) return new Response("Session not found", { status: 404 });
  const rows: NonNullable<ParticipantQuestionnaire["nvlt"]>["questions"] = await request.json().catch(() => null);
  const expected = getConfiguredNvltLevels().flatMap(level =>
    level.questions.map(question => ({ level: level.id, question }))
  );
  const progress = new URL(request.url).searchParams.get("nextQuestionIndex");
  const nextQuestionIndex = progress === null ? expected.length : Number(progress);
  if (!Number.isInteger(nextQuestionIndex) || nextQuestionIndex < 0 || nextQuestionIndex > expected.length) return new Response("Invalid progress", { status: 400 });
  if (!Array.isArray(rows) || rows.length !== expected.length || expected.some(({ level, question }, i) => {
    const row = rows[i];
    if (!row || row.level !== level || row.order !== question.order ||
        !Number.isSafeInteger(row.durationMs) || row.durationMs < 0 ||
        !Array.isArray(row.selections) || row.selections.length !== question.prompts.length) return true;
    const answers = row.selections.filter(value => value !== null);
    return new Set(answers).size !== answers.length ||
      answers.some(value => !Number.isInteger(value) || value < 1 || value > question.words.length);
  })) return new Response("Invalid NVLT answers", { status: 400 });
  try {
    await saveNvlt(id, {
      version: getNvltMetadata().id, submittedAt: new Date().toISOString(),
      ...(nextQuestionIndex < expected.length ? { nextQuestionIndex } : {}),
      questions: rows.map(({ level, order, selections, durationMs }) => ({ level, order, selections, durationMs }))
    });
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof NvltRequiredError) return new Response(error.message, { status: 409 });
    return new Response("NVLT save failed", { status: 500 });
  }
}
