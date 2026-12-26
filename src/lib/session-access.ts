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

export function resumeToken(id: string, expires: number) {
  return createHmac("sha256", signature(id)).update(`frances:resume:v1:${expires}`).digest("hex");
}

export function validResumeToken(id: string, expires: number, token: string) {
  return /^[a-z0-9]+$/i.test(id) && Number.isSafeInteger(expires) && expires > Date.now() &&
    /^[a-f0-9]{64}$/.test(token) && timingSafeEqual(Buffer.from(token), Buffer.from(resumeToken(id, expires)));
}

export function nvltFollowUpToken(id: string, expires: number) {
  return createHmac("sha256", signature(id)).update(`frances:nvlt-follow-up:v1:${expires}`).digest("hex");
}

export function validNvltFollowUpToken(id: string, expires: number, token: string) {
  return /^[a-z0-9]+$/i.test(id) && Number.isSafeInteger(expires) && expires > Date.now() &&
    /^[a-f0-9]{64}$/.test(token) && timingSafeEqual(Buffer.from(token), Buffer.from(nvltFollowUpToken(id, expires)));
}

function nvltCookieName(id: string) { return (process.env.VERCEL ? "__Host-" : "") + "frances-nvlt-only-" + id; }

export function issueNvltFollowUpCookie(response: NextResponse, id: string, expires: number) {
  response.cookies.set(nvltCookieName(id), `${expires}.${nvltFollowUpToken(id, expires)}`, {
    httpOnly: true, sameSite: "lax", secure: Boolean(process.env.VERCEL), path: "/", maxAge: Math.max(0, Math.floor((expires - Date.now()) / 1000))
  });
}

export function ownsNvltFollowUp(request: Request, id: string) {
  if (!/^[a-z0-9]+$/i.test(id)) return false;
  const cookies = request instanceof NextRequest ? request.cookies : new NextRequest(request.url, { headers: request.headers }).cookies;
  const [expires, token] = (cookies.get(nvltCookieName(id))?.value ?? "").split(".");
  return validNvltFollowUpToken(id, Number(expires), token ?? "");
}
