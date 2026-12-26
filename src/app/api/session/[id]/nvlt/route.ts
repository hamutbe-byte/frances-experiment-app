import { ownsSession } from "@/lib/session-access";
import { NvltRequiredError } from "@/lib/nvlt-gate";
import { saveNvlt } from "@/lib/store";
import { parseNvltSubmission } from "@/lib/nvlt-submission";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!ownsSession(request, id)) return new Response("Session not found", { status: 404 });
  const record = await parseNvltSubmission(request);
  if (record instanceof Response) return record;
  try {
    await saveNvlt(id, record);
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof NvltRequiredError) return new Response(error.message, { status: 409 });
    return new Response("NVLT save failed", { status: 500 });
  }
}
