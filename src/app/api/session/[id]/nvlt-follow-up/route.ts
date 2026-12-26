import { after } from "next/server";
import { ownsNvltFollowUp } from "@/lib/session-access";
import { hasCompletedNvlt, NvltRequiredError } from "@/lib/nvlt-gate";
import { parseNvltSubmission } from "@/lib/nvlt-submission";
import { getSessionBundle, saveNvlt } from "@/lib/store";
import { syncNvltFollowUp } from "@/lib/sheets";

type Params = { params: Promise<{ id: string }> };

export const maxDuration = 60;

export async function GET(request: Request, { params }: Params) {
  const { id } = await params;
  if (!ownsNvltFollowUp(request, id)) return new Response("Not found", { status: 404 });
  const bundle = await getSessionBundle(id);
  if (!bundle?.questionnaire || bundle.session.status !== "complete") return new Response("Not found", { status: 404 });
  return Response.json({ nvlt: bundle.questionnaire.nvlt ?? null, completed: hasCompletedNvlt(bundle.questionnaire) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  if (!ownsNvltFollowUp(request, id)) return new Response("Not found", { status: 404 });
  const record = await parseNvltSubmission(request, true);
  if (record instanceof Response) return record;
  try {
    await saveNvlt(id, record, true);
    if (record.nextQuestionIndex === undefined && process.env.GOOGLE_SHEETS_ID) after(() => syncNvltFollowUp(id));
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof NvltRequiredError) return new Response(error.message, { status: 409 });
    return new Response("NVLT save failed", { status: 500 });
  }
}
