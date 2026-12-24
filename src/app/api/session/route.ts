import { NextResponse } from "next/server";

import { createSession } from "@/lib/store";
import { issueOwnerCookie } from "@/lib/session-access";
import type { CreateSessionInput } from "@/lib/types";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as CreateSessionInput;
    if (!body?.studySlug || !body?.device) {
      return new NextResponse("Invalid session payload.", { status: 400 });
    }

    const result = await createSession({
      ...body,
      device: {
        ...body.device,
        editModeDeployment: process.env.NEXT_PUBLIC_CONTENT_EDITOR_ENABLED?.trim() === "true",
        automatedTest: request.headers.get("x-frances-automated-test") === "participant-bot"
      }
    });
    const response = NextResponse.json(result);
    issueOwnerCookie(response, result.session.id);
    return response;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to create session.";
    return new NextResponse(message, { status: 500 });
  }
}
