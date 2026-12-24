import { ownsSession } from "@/lib/session-access";
import { NvltRequiredError } from "@/lib/nvlt-gate";
import { after, NextResponse } from "next/server";
import { syncCompletedSession } from "@/lib/sheets";

export const maxDuration = 60;

import { saveMatchingResponse } from "@/lib/store";
import type { MatchingAnswer } from "@/lib/types";

interface Params {
  params: Promise<{
    id: string;
  }>;
}

export async function POST(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    if (!ownsSession(request, id)) return new Response("Session not found", { status: 404 });
    const body = (await request.json()) as {
      trialIndex: number;
      answer: MatchingAnswer;
      responseTimeMs: number;
    };

    const result = await saveMatchingResponse(id, body);
    if (result.justCompleted && process.env.GOOGLE_SHEETS_ID) {
      after(() => syncCompletedSession(id));
    }
    return NextResponse.json({
      nextTrialIndex: result.nextTrialIndex,
      completed: result.completed
    });
  } catch (error) {
    if (error instanceof NvltRequiredError) return new Response(error.message, { status: 409 });
    const message = error instanceof Error ? error.message : "Failed to save matching response.";
    return new NextResponse(message, { status: 500 });
  }
}
