import assert from "node:assert/strict";
import { displayCountryName } from "@/content/country-options";
import { getSupabaseClient } from "@/lib/store";

async function main() {
  const db = getSupabaseClient();
  const apply = process.argv.includes("--apply");
  let inspected = 0;
  let changed = 0;
  for (;;) {
    const { data, error } = await db.from("sessions").select("id,updated_at,questionnaire")
      .eq("study_slug", process.env.NEXT_PUBLIC_DEFAULT_STUDY_SLUG?.trim() || "frances-2020")
      .order("id").range(inspected, inspected + 999);
    if (error || !data) throw new Error("Unable to read sessions");
    for (const row of data) {
      if (!row.questionnaire) continue;
      const next = { ...row.questionnaire };
      for (const key of ["countryOfBirth", "immigrationCountry"] as const) {
        if (typeof next[key] === "string") next[key] = displayCountryName(next[key]);
      }
      if (next.countryOfBirth === row.questionnaire.countryOfBirth && next.immigrationCountry === row.questionnaire.immigrationCountry) continue;
      if (apply) {
        // Guard against concurrent session updates; never alter timestamps or
        // other questionnaire fields, including NVLT and historical responses.
        const { data: saved, error: writeError } = await db.from("sessions").update({ questionnaire: next })
          .eq("id", row.id).eq("updated_at", row.updated_at).select("questionnaire,updated_at").maybeSingle();
        if (writeError || !saved) throw new Error("Country migration blocked by a concurrent change or write error");
        assert.deepEqual(saved.questionnaire, next);
        assert.equal(saved.updated_at, row.updated_at);
      }
      changed++;
    }
    inspected += data.length;
    if (data.length < 1000) break;
  }
  console.log({ inspected, changed, applied: apply });
}

main().catch(() => { console.error("Country migration failed; no research data logged"); process.exitCode = 1; });
