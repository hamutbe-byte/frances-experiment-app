import { adminAccess, challenge } from "@/lib/admin-auth";
import { syncSheets } from "@/lib/sheets";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  if (!await adminAccess(request.headers.get("authorization"))) return challenge();
  const payload = await request.json().catch(() => null);
  if (payload?.confirm !== "backfill-participant-columns") return new Response("Explicit backfill confirmation required", { status: 400 });
  try {
    const counts = await syncSheets(undefined, true);
    console.info("Admin Sheets participant backfill verified", counts);
    return Response.json(counts, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("Admin Sheets refresh failed; check credentials or stale non-bot rows.");
    return new Response("Sheets refresh failed", { status: 500 });
  }
}
