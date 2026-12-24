import { NextResponse } from "next/server";
import { createHash } from "node:crypto";

import { createSession } from "@/lib/store";
import { issueOwnerCookie } from "@/lib/session-access";
import { nvltSessionPath, productionRequiresNvlt } from "@/lib/nvlt-gate";
import type { CreateSessionInput } from "@/lib/types";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as CreateSessionInput;
    if (!body?.studySlug || !body?.device) {
      return new NextResponse("Invalid session payload.", { status: 400 });
    }
    if (productionRequiresNvlt() && !body.questionnaire) return new NextResponse("Questionnaire required", { status: 400 });

    const key = request.headers.get("x-frances-creation-key");
    if (key && !/^[a-f0-9]{32}$/i.test(key)) return new NextResponse("Invalid creation key", { status: 400 });
    const id = key ? createHash("sha256").update(`frances:create:${body.studySlug}:${key}`).digest("hex").slice(0, 32) : undefined;
    const result = await createSession({
      ...body,
      device: {
        ...body.device,
        editModeDeployment: process.env.NEXT_PUBLIC_CONTENT_EDITOR_ENABLED?.trim() === "true",
        automatedTest: request.headers.get("x-frances-automated-test") === "participant-bot"
      }
    }, id);
    const response = NextResponse.json(productionRequiresNvlt() ? { ...result, nextPath: nvltSessionPath(result.session.studySlug, result.session.id) } : result);
    issueOwnerCookie(response, result.session.id);
    return response;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to create session.";
    return new NextResponse(message, { status: 500 });
  }
}
