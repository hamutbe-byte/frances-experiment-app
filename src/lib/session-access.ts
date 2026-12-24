import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, type NextResponse } from "next/server";
import { isSupabaseMode } from "@/lib/store";

function protectedSession() {
  return Boolean(process.env.VERCEL) || isSupabaseMode();
}

function signature(id: string) {
  const key = process.env.SESSION_SIGNING_SECRET || process.env.CRON_SECRET ||
    (!process.env.VERCEL && process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (!key || key.length < 32) throw new Error("Session signing is not configured");
  return createHmac("sha256", key).update("frances:owner:v1:" + id).digest("hex");
}

function cookieName(id: string) {
  return (process.env.VERCEL ? "__Host-" : "") + "frances-owner-" + id;
}

export function issueOwnerCookie(response: NextResponse, id: string) {
  if (!protectedSession()) return;
  response.cookies.set(cookieName(id), signature(id), {
    httpOnly: true, sameSite: "lax", secure: Boolean(process.env.VERCEL),
    path: "/", maxAge: 7 * 24 * 3600
  });
}

export function ownsSession(request: Request, id: string) {
  if (!protectedSession()) return true;
  if (!/^[a-z0-9]+$/i.test(id)) return false;
  const cookies = request instanceof NextRequest ? request.cookies : new NextRequest(request.url, { headers: request.headers }).cookies;
  const token = cookies.get(cookieName(id))?.value;
  return !!token && /^[a-f0-9]{64}$/.test(token) && timingSafeEqual(Buffer.from(token), Buffer.from(signature(id)));
}
