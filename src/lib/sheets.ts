import { JWT } from "google-auth-library";
import { getSupabaseClient } from "@/lib/store";

const questionnaire = [
  "submittedAt", "age", "gender", "languagesByDominance", "languagesByAcquisition",
  "currentExposure", "readingPreference", "speakingPreference", "writingPreference",
  "listeningPreference", "cultures", "yearsOfEducation", "academicEnglishPlacement",
  "englishCourseLevel", "countryOfBirth", "ageAtImmigration", "immigrationCountry",
  "immigrationYears", "educationLevel", "educationLevelOther", "otherImmigrationDetails",
  "hasVisionProblem", "hasHearingImpairment", "hasLanguageDisability", "hasLearningDisability",
  "hasAttentionDisorder", "disabilityExplanation", "languageProfiles"
];

const phases = [
  ["Learning", "comprehension_responses", "trial_index answer correct response_time_ms answered_at"],
  ["Memory", "distractor_responses", "trial_index direction sequence_length shown_sequence response_sequence correct response_time_ms answered_at"],
  ["Recall", "recall_responses", "prompt_index pseudoword text first_keystroke_latency_ms total_response_time_ms edit_count is_empty pasted paste_count submitted_at"],
  ["Recognition", "recognition_responses", "prompt_index pseudoword selected_option_index selected_option_text correct response_time_ms answered_at"],
  ["Matching", "matching_responses", "trial_index picture_id condition answer correct response_time_ms answered_at"],
  ["Telemetry", "telemetry_events", "id stage event_type created_at payload"]
] as const;

type Row = Record<string, unknown>;
type Tab = { title: string; rows: unknown[][] };
type Grid = { sheetId: number; title: string; gridProperties: { rowCount: number; columnCount: number } };
const prefix = "Frances_";
const common = ["session_id", "edit_mode_deployment", "automated_test", "study_slug", "version_id"];
const metadata = ["status", "created_at", "updated_at", "completed_at", "version_number", "recall_prompt_order", "matching_trial_order"];

export function makeTabs(sessions: Row[], responses: Row[][]): Tab[] {
  const flags = new Map<unknown, unknown[]>();
  const participants: unknown[][] = [[...common, ...metadata, ...questionnaire]];
  for (const session of sessions) {
    const device = session.device as Row | null;
    const answers = session.questionnaire as Row | null;
    const base = [session.id, device?.editModeDeployment, device?.automatedTest, session.study_slug, session.version_id];
    flags.set(session.id, base);
    participants.push([...base, ...metadata.map(k => session[k]), ...questionnaire.map(k => answers?.[k])]);
  }
  const tabs = [{ title: prefix + "Participants", rows: participants }];
  phases.forEach(([name, , fields], i) => {
    const columns = fields.split(" ");
    const rows: unknown[][] = [[...common, ...columns]];
    for (const response of responses[i]) {
      const base = flags.get(response.session_id);
      if (base) rows.push([...base, ...columns.map(k => response[k])]);
    }
    tabs.push({ title: prefix + name, rows });
  });
  return tabs;
}

async function loadTabs() {
  const db = getSupabaseClient();
  async function read(table: string, fields: string, key: string) {
    const rows: Row[] = [];
    for (;;) {
      let query = db.from(table).select(fields, { count: "exact" });
      if (table === "sessions") {
        query = query.eq("study_slug", process.env.NEXT_PUBLIC_DEFAULT_STUDY_SLUG?.trim() || "frances-2020");
      } else {
        query = query.order("session_id");
      }
      const { data, count, error } = await query.order(key).range(rows.length, rows.length + 999);
      if (error || !data || count === null) throw new Error("Supabase read failed");
      rows.push(...(data as unknown as Row[]));
      if (rows.length >= count) return rows;
      if (!data.length) throw new Error("Incomplete Supabase page");
    }
  }
  const sessions = await read("sessions", ["id", "device", "study_slug", "version_id", "questionnaire", ...metadata].join(","), "id");
  const responses = await Promise.all(phases.map(([, table, fields]) =>
    read(table, "session_id," + fields.split(" ").join(","), fields.split(" ")[0])
  ));
  return makeTabs(sessions, responses);
}

// Explicit stringValue keeps even answers beginning with '=' literal.
export function cell(value: unknown) {
  if (value == null) return {};
  if (typeof value === "number") return { userEnteredValue: { numberValue: value } };
  if (typeof value === "boolean") return { userEnteredValue: { boolValue: value } };
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (text.length > 50000) throw new Error("Cell exceeds Google Sheets limit");
  return { userEnteredValue: { stringValue: text } };
}

export function refreshRequests(tab: Tab, grid: Grid) {
  const { sheetId, gridProperties } = grid;
  const requests: unknown[] = [];
  for (const dimension of ["ROWS", "COLUMNS"] as const) {
    const length = dimension === "ROWS" ? tab.rows.length - gridProperties.rowCount
      : tab.rows[0].length - gridProperties.columnCount;
    if (length > 0) requests.push({ appendDimension: { sheetId, dimension, length } });
  }
  // The unbounded range clears stale values after a deletion in Supabase.
  requests.push({ updateCells: {
    range: { sheetId }, fields: "userEnteredValue",
    rows: tab.rows.map(row => ({ values: row.map(cell) }))
  } });
  return requests;
}

export async function syncSheets() {
  const id = process.env.GOOGLE_SHEETS_ID?.trim();
  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || "{}");
  if (!id || !/^[\w-]+$/.test(id) || !credentials.client_email || !credentials.private_key) {
    throw new Error("Missing Google Sheets configuration");
  }
  const auth = new JWT({
    email: credentials.client_email, key: credentials.private_key,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"]
  });
  const url = "https://sheets.googleapis.com/v4/spreadsheets/" + id;
  const batch = (requests: unknown[]) => auth.request({
    url: url + ":batchUpdate", method: "POST", data: { requests }, timeout: 45000
  });
  const tabs = await loadTabs();
  const { data } = await auth.request<{ sheets: { properties: Grid }[] }>({
    url: url + "?fields=sheets(properties(sheetId,title,gridProperties))"
  });
  const grids = new Map(data.sheets.map(s => [s.properties.title, s.properties]));
  const existing = tabs.filter(tab => grids.has(tab.title));
  if (existing.length) {
    const ranges = existing.map(tab => "ranges=" + tab.title + "!A1:E1").join("&");
    const headers = await auth.request<{ valueRanges: { values?: string[][] }[] }>({
      url: url + "/values:batchGet?" + ranges
    });
    if (headers.data.valueRanges.length !== existing.length ||
      headers.data.valueRanges.some(r => JSON.stringify(r.values?.[0]) !== JSON.stringify(common))) {
      throw new Error("Unexpected spreadsheet headers");
    }
  }
  const ids = new Set(data.sheets.map(s => s.properties.sheetId));
  let nextId = 1;
  for (const tab of tabs) {
    const requests: unknown[] = [];
    let grid = grids.get(tab.title);
    if (!grid) {
      while (ids.has(nextId)) nextId++;
      grid = { sheetId: nextId++, title: tab.title, gridProperties: {
        rowCount: tab.rows.length, columnCount: tab.rows[0].length
      } };
      requests.push({ addSheet: { properties: grid } });
    }
    await batch([...requests, ...refreshRequests(tab, grid)]);
  }
  const ranges = tabs.map(tab => "ranges=" + tab.title).join("&");
  const readback = await auth.request<{ valueRanges: { values?: unknown[][] }[] }>({
    url: url + "/values:batchGet?valueRenderOption=UNFORMATTED_VALUE&" + ranges
  });
  for (const [i, tab] of tabs.entries()) {
    const actual = readback.data.valueRanges[i]?.values;
    // Sheets omits trailing empty cells. Compare false and zero without coercion.
    if (actual?.length !== tab.rows.length || tab.rows.some((row, r) =>
      row.some((value, c) => {
        const expected = value != null && typeof value === "object" ? JSON.stringify(value) : value;
        return (actual[r]?.[c] ?? "") !== (expected ?? "");
      })
    )) throw new Error("Sheets readback mismatch: " + tab.title);
  }
  console.info("Sheets readback verified", {
    questionnaires: tabs[0].rows.slice(1).filter(row => row[common.length + metadata.length]).length
  });
  return Object.fromEntries(tabs.map(tab => [tab.title, tab.rows.length - 1]));
}
