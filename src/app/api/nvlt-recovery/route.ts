import { NextRequest, NextResponse } from "next/server";
import { issueNvltFollowUpCookie, validNvltFollowUpToken } from "@/lib/session-access";
import { getSessionBundle } from "@/lib/store";

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id") ?? "";
  const expires = Number(request.nextUrl.searchParams.get("expires"));
  const token = request.nextUrl.searchParams.get("token") ?? "";
  if (!validNvltFollowUpToken(id, expires, token)) return new Response("Invalid or expired link", { status: 404 });
  const bundle = await getSessionBundle(id);
  if (!bundle?.questionnaire || bundle.session.status !== "complete" || !bundle.session.completedAt) return new Response("Not found", { status: 404 });
  const response = NextResponse.redirect(new URL(`/nvlt/follow-up?session=${encodeURIComponent(id)}`, request.url));
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  issueNvltFollowUpCookie(response, id, expires);
  return response;
}
