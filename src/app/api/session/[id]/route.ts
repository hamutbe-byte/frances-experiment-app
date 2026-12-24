import { ownsSession } from "@/lib/session-access";
import { NvltRequiredError } from "@/lib/nvlt-gate";
import { NextResponse } from "next/server";

import { getSessionBundle, updateSessionStatus } from "@/lib/store";
import type { SessionStage } from "@/lib/types";

interface Params {
  params: Promise<{
    id: string;
  }>;
}

export async function GET(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    if (!ownsSession(request, id)) return new Response("Session not found", { status: 404 });
    const bundle = await getSessionBundle(id);
    if (!bundle) {
      return new NextResponse("Session not found", { status: 404 });
    }

    return NextResponse.json(bundle);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load session.";
    return new NextResponse(message, { status: 500 });
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    if (!ownsSession(request, id)) return new Response("Session not found", { status: 404 });
    const body = (await request.json()) as { status: SessionStage };
    if (!["learning", "distractor", "recall", "matching"].includes(body.status)) return new Response(null, { status: 400 });
    const bundle = await updateSessionStatus(id, body.status);
    return NextResponse.json(bundle);
  } catch (error) {
    if (error instanceof NvltRequiredError) return new Response(error.message, { status: 409 });
    const message = error instanceof Error ? error.message : "Failed to update session.";
    return new NextResponse(message, { status: 500 });
  }
}
