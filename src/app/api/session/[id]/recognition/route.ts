import { ownsSession } from "@/lib/session-access";
import { NvltRequiredError } from "@/lib/nvlt-gate";
import { NextResponse } from "next/server";

import { saveRecognitionResponse } from "@/lib/store";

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
      promptIndex: number;
      selectedOptionIndex: number;
      responseTimeMs: number;
    };

    const result = await saveRecognitionResponse(id, body);
    return NextResponse.json({
      nextPromptIndex: result.nextPromptIndex,
      completed: result.completed
    });
  } catch (error) {
    if (error instanceof NvltRequiredError) return new Response(error.message, { status: 409 });
    const message = error instanceof Error ? error.message : "Failed to save recognition response.";
    return new NextResponse(message, { status: 500 });
  }
}
