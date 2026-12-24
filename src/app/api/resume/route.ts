import { NextRequest, NextResponse } from "next/server";
import { issueOwnerCookie, validResumeToken } from "@/lib/session-access";
import { getSessionBundle } from "@/lib/store";
import { buildStudyPathWithSession } from "@/lib/study-paths";

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id") ?? "";
  const expires = Number(request.nextUrl.searchParams.get("expires"));
  const token = request.nextUrl.searchParams.get("token") ?? "";
  if (!validResumeToken(id, expires, token)) return new Response("Invalid or expired link", { status: 404 });
  const bundle = await getSessionBundle(id);
  if (!bundle?.questionnaire) return new Response("Not found", { status: 404 });
  const response = NextResponse.redirect(new URL(buildStudyPathWithSession(bundle.session.studySlug, "start", id), request.url));
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  issueOwnerCookie(response, id);
  return response;
}
