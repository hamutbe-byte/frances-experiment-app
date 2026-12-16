import { timingSafeEqual } from "node:crypto";
import { syncSheets } from "@/lib/sheets";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  const sent = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from("Bearer " + secret);
  if (!secret || secret.length < 32 || sent.length !== expected.length || !timingSafeEqual(sent, expected)) {
    return new Response(null, { status: 401 });
  }
  try {
    const counts = await syncSheets();
    console.info("Sheets refresh complete", counts);
    return Response.json(counts, { headers: { "Cache-Control": "no-store" } });
  } catch {
    // Google client errors may contain credentials and participant data.
    console.error("Sheets refresh failed; check credentials, tab headers and database access.");
    return new Response("Sheets refresh failed", { status: 500 });
  }
}
