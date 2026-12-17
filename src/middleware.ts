import { NextResponse, type NextRequest } from "next/server";
import { adminAccess, challenge, localEditor } from "@/lib/admin-auth";

export async function middleware(request: NextRequest) {
  if (!await adminAccess(request.headers.get("authorization"))) return challenge();
  if (!localEditor() && /^\/(api\/)?admin\/content(\/|$)/.test(request.nextUrl.pathname)) {
    return new Response(null, { status: 404 });
  }
  const response = NextResponse.next();
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = { matcher: ["/admin/:path*", "/api/admin/:path*"] };
