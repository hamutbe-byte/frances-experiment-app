import { JWT } from "google-auth-library";
import { randomUUID } from "node:crypto";
import { composeBundleFromRows, getSupabaseClient } from "@/lib/store";
import { bundlesToWideRows, isInactiveWideColumn } from "@/lib/wide-csv";
import { getStudy } from "@/lib/study";
import { scoreNvltSelections } from "@/lib/nvlt-scoring";
import { displayCountryName } from "@/content/country-options";
import type { SessionBundle } from "@/lib/types";

const questionnaire = [
  "firstName", "lastName", "age", "gender", "languagesByDominance", "languagesByAcquisition",
  "currentExposure", "readingPreference", "speakingPreference", "writingPreference",
  "listeningPreference", "countryOfBirth", "ageAtImmigration", "immigrationCountry", "immigrationYears",
  "yearsOfEducation", "englishCourseLevel", "academicEnglishPlacement",
  "hasVisionProblem", "hasHearingImpairment", "hasLanguageDisability", "hasLearningDisability",
  "hasAttentionDisorder", "disabilityExplanation"
];
const languageFields = [
  "language", "ageBeganAcquiring", "ageBecameFluent", "ageBeganReading", "ageBecameFluentReading",
  "countryYears", "familyYears", "schoolWorkYears", "motherTongueExposureAge",
  "speakingProficiency", "understandingSpokenLanguageProficiency", "readingProficiency",
  "learningByFamily", "learningByLanguageTapesSelfInstruction", "learningByFriends", "learningByWatchingTv", "learningByReading", "learningByListeningToRadio",
  "exposureToFamily", "exposureToRadioMusic", "exposureToFriends", "exposureToReading", "exposureToWatchingTv", "exposureToLanguageLabSelfInstruction"
];

const questionnaireValue = (key: string, value: unknown) => key === "countryOfBirth" || key === "immigrationCountry"
  ? typeof value === "string" ? displayCountryName(value) : value
  : typeof value === "boolean" ? value ? "yes" : "no" : value;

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
const secondsHeader = (key: string) => key.replace(/_ms$/, "_seconds");
const secondsValue = (key: string, value: unknown) => key.endsWith("_ms") && typeof value === "number" ? value / 1000 : value;
const singleRow = (title: string) => ["Participants", "Questionnaire", "Wide"].some(name => title === prefix + name);
const responseKeys = (title: string) => singleRow(title) ? [] : title === prefix + "NVLT" ? ["level", "question_order"] : [title === prefix + "Telemetry" ? "id" : title === prefix + "Languages" ? "profile_index" : [prefix + "Recall", prefix + "Recognition"].includes(title) ? "prompt_index" : "trial_index"];
const rowKey = (title: string, row: unknown[], header: unknown[]) => JSON.stringify([row[0], ...responseKeys(title).map(key => row[header.indexOf(key)])].map(value => String(value ?? "")));
const nvltScoreColumns = ["selection_1_correct", "selection_2_correct", "selection_3_correct"];
const recallScoreColumns = ["correct"];

export function scoreRecall(text: unknown, pseudoword: unknown): boolean | undefined {
  if (typeof pseudoword !== "string" || !pseudoword.trim()) return undefined;
  return typeof text === "string" && text.trim().toLowerCase() === pseudoword.trim().toLowerCase();
}

export function makeTabs(sessions: Row[], responses: Row[][], bundles: SessionBundle[] = []): Tab[] {
  const flags = new Map<unknown, unknown[]>();
  const participantFields = ["consentAcceptedAt", "submittedAt"];
  const participants: unknown[][] = [["session_id", "edit_mode_deployment", "automated_test", "version_id", ...metadata, "completion_code", ...participantFields, "questionnaire_duration_seconds", "nvlt_version", "nvlt_submitted_at", "nvlt_follow_up", "nvlt_completed"]];
  const questionnaires: unknown[][] = [["session_id", ...questionnaire]];
  const languages: unknown[][] = [["session_id", "profile_index", ...languageFields]];
  for (const session of sessions) {
    const device = session.device as Row | null;
    const answers = session.questionnaire as Row | null;
    const base = [session.id, device?.editModeDeployment, device?.automatedTest, session.study_slug, session.version_id];
    flags.set(session.id, base);
    const nvlt = answers?.nvlt as Row | undefined;
    participants.push([base[0], base[1], base[2], base[4], ...metadata.map(k => session[k]), session.completion_code, ...participantFields.map(k => answers?.[k]), secondsValue("duration_ms", answers?.questionnaireDurationMs), nvlt?.version, nvlt?.submittedAt, nvlt ? nvlt.followUp ?? false : undefined, nvlt ? nvlt.nextQuestionIndex === undefined : undefined]);
    questionnaires.push([session.id, ...questionnaire.map(k => questionnaireValue(k, answers?.[k]))]);
    if (Array.isArray(answers?.languageProfiles)) for (const [index, profile] of answers.languageProfiles.entries()) {
      languages.push([session.id, index + 1, ...languageFields.map(k => profile?.[k])]);
    }
  }
  const tabs = [{ title: prefix + "Participants", rows: participants }, { title: prefix + "Questionnaire", rows: questionnaires }, { title: prefix + "Languages", rows: languages }];
  phases.forEach(([name, , fields], i) => {
    const columns = fields.split(" ");
    const rows: unknown[][] = [["session_id", ...columns.map(secondsHeader), ...(name === "Matching" ? ["display_word"] : name === "Recall" ? recallScoreColumns : [])]];
    for (const response of responses[i]) {
      const base = flags.get(response.session_id);
      if (base) {
        const trial = name === "Matching" ? getStudy(String(base[3]))?.matchingTrials.find(t => t.trialIndex === response.trial_index && t.pictureId === response.picture_id) : undefined;
        rows.push([base[0], ...columns.map(k => secondsValue(k, response[k])), ...(name === "Matching" ? [trial?.displayWord] : name === "Recall" ? [scoreRecall(response.text, response.pseudoword)] : [])]);
      }
    }
    tabs.push({ title: prefix + name, rows });
  });
  const [wideHeader, ...wideRows] = bundlesToWideRows(bundles);
  // Wide is a standalone analysis dataset; keep participant metadata once per row.
  const duplicate = new Set(["session_study_slug"]);
  const indexes = wideHeader.flatMap((key, i) => duplicate.has(String(key)) ? [] : [i]);
  tabs.push({ title: prefix + "Wide", rows: [
    indexes.map(i => wideHeader[i]),
    ...wideRows.map(row => indexes.map(i => row[i]))
  ] });
  const nvltRows: unknown[][] = [["session_id", "level", "question_order", "duration_seconds", "selection_1", "selection_2", "selection_3", "submitted_at", ...nvltScoreColumns]];
  for (const bundle of bundles) {
    const nvlt = bundle.questionnaire?.nvlt;
    if (!nvlt) continue;
    for (const q of nvlt.questions.slice(0, nvlt.nextQuestionIndex ?? nvlt.questions.length)) nvltRows.push([
      bundle.session.id, q.level, q.order, q.durationMs / 1000,
      q.selections[0], q.selections[1], q.selections[2], nvlt.submittedAt,
      ...scoreNvltSelections(nvlt.version, q.level, q.order, q.selections)
    ]);
  }
  tabs.push({ title: prefix + "NVLT", rows: nvltRows });
  return tabs;
}

async function loadTabs(sessionId?: string) {
  const db = getSupabaseClient();
  async function read(table: string, fields: string, key: string) {
    const rows: Row[] = [];
    for (;;) {
      let query = db.from(table).select(fields, { count: "exact" });
      if (sessionId) query = query.eq(table === "sessions" ? "id" : "session_id", sessionId);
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
  const sessions = await read("sessions", ["id", "device", "study_slug", "version_id", "completion_code", "questionnaire", ...metadata].join(","), "id");
  if (sessionId && (sessions.length !== 1 || !sessions[0].completed_at)) throw new Error("Missing completion");
  const responses = await Promise.all(phases.map(([, table, fields]) =>
    read(table, "session_id," + (table === "comprehension_responses" ? "study_slug,version_id," : "") + fields.split(" ").join(","), fields.split(" ")[0])
  ));
  type BundleArgs = Parameters<typeof composeBundleFromRows>;
  const grouped = responses.map(rows => {
    const groups = new Map<unknown, Row[]>();
    for (const row of rows) {
      if (!groups.has(row.session_id)) groups.set(row.session_id, []);
      groups.get(row.session_id)!.push(row);
    }
    return groups;
  });
  const bundles = sessions.map(session => {
    const rows = grouped.map(group => group.get(session.id) ?? []);
    return composeBundleFromRows(session as unknown as BundleArgs[0], session.questionnaire as BundleArgs[1],
      rows[0] as unknown as BundleArgs[2], rows[1] as unknown as BundleArgs[3], rows[2] as unknown as BundleArgs[4],
      rows[3] as unknown as BundleArgs[5], rows[4] as unknown as BundleArgs[6], rows[5] as unknown as BundleArgs[7]);
  });
  return makeTabs(sessions, responses, bundles);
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
  // Explicitly cover the old grid so removed headers and stale cells are cleared.
  requests.push({ updateCells: {
    range: { sheetId, startRowIndex: 0, startColumnIndex: 0, endRowIndex: Math.max(gridProperties.rowCount, tab.rows.length), endColumnIndex: Math.max(gridProperties.columnCount, tab.rows[0].length) }, fields: "userEnteredValue",
    rows: tab.rows.map(row => ({ values: row.map(cell) }))
  } });
  return requests;
}

// Column A identifies the participant; response keys are resolved by header.
export function alignSessionTab(tab: Tab, existingHeader: unknown[]): Tab {
  if (!existingHeader.length) return tab;
  const incoming = tab.rows[0].map(String);
  const existing = existingHeader.map(String);
  if (new Set(existing).size !== existing.length || existing.some(key => !key)) throw new Error("Invalid existing headers");
  // Never move existing columns during a per-session update, even when the new
  // participant has more responses or telemetry fields than previous rows.
  const header = [...existing, ...incoming.filter(key => !existing.includes(key))];
  const positions = new Map(incoming.map((key, i) => [key, i]));
  return { title: tab.title, rows: [header, ...tab.rows.slice(1).map(row => header.map(key => row[positions.get(key) ?? -1]))] };
}

export function sessionRequests(tab: Tab, grid: Grid, current: unknown[][], sessionId: string, appendOnly = false) {
  const requests: unknown[] = [];
  const { sheetId } = grid;
  const extra = tab.rows[0].length - grid.gridProperties.columnCount;
  if (extra > 0) requests.push({ appendDimension: { sheetId, dimension: "COLUMNS", length: extra } });
  const key = (row: unknown[]) => rowKey(tab.title, row, tab.rows[0]);
  const positions = new Map<string, number>();
  current.forEach((row, i) => {
    if (row[0] === sessionId) positions.set(key(row), i);
  });
  const append = [];
  for (const [i, row] of tab.rows.entries()) {
    const rowIndex = i === 0 ? 0 : positions.get(key(row));
    const values = row.map(cell);
    if (rowIndex === undefined) append.push({ values });
    else if (!appendOnly || i === 0) requests.push({ updateCells: {
      start: { sheetId, rowIndex, columnIndex: 0 }, fields: "userEnteredValue", rows: [{ values }]
    } });
  }
  if (append.length) requests.push({ appendCells: { sheetId, rows: append, fields: "userEnteredValue" } });
  return requests;
}

export function backfillRequests(tab: Tab, grid: Grid, current: unknown[][], canonicalHeader: unknown[], existingHeader: unknown[], nvltOnly = false, telemetryOnly = false) {
  const { sheetId } = grid;
  const requests: unknown[] = [];
  const header = tab.rows[0];
  const extra = header.length - grid.gridProperties.columnCount;
  if (extra > 0) requests.push({ appendDimension: { sheetId, dimension: "COLUMNS", length: extra } });
  requests.push({ updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, fields: "userEnteredValue", rows: [{ values: header.map(cell) }] } });
  const positions = new Map<unknown, number>();
  current.slice(1).forEach((row, i) => {
    if (!row[0]) return;
    if (positions.has(row[0])) throw new Error("Duplicate session rows in spreadsheet; refusing migration");
    positions.set(row[0], i + 1);
  });
  const personal = new Set(["firstName", "lastName", "dateOfBirth", "usaImmigrationDate"]);
  const columns = header.flatMap((name, i) => canonicalHeader.includes(name) &&
    (telemetryOnly ? String(name).startsWith("telemetry_") : nvltOnly ? name === "nvlt" || String(name).startsWith("nvlt_") : tab.title === prefix + "Wide" || personal.has(String(name)) || !existingHeader.includes(name)) ? [i] : []);
  const groups: number[][] = [];
  for (const index of columns) {
    const previous = groups.at(-1);
    if (previous && previous.at(-1) === index - 1) previous.push(index);
    else groups.push([index]);
  }
  const append: { values: ReturnType<typeof cell>[] }[] = [];
  const verify = new Map<unknown, number[]>();
  for (const row of tab.rows.slice(1)) {
    const rowIndex = positions.get(row[0]);
    if (rowIndex === undefined) {
      append.push({ values: row.map(cell) });
      verify.set(row[0], header.flatMap((name, i) => canonicalHeader.includes(name) ? [i] : []));
    } else {
      verify.set(row[0], columns);
      for (const group of groups) requests.push({ updateCells: {
        start: { sheetId, rowIndex, columnIndex: group[0] }, fields: "userEnteredValue",
        rows: [{ values: group.map(i => cell(row[i])) }]
      } });
    }
  }
  if (append.length) requests.push({ appendCells: { sheetId, rows: append, fields: "userEnteredValue" } });
  return { requests, verify };
}

export async function syncCompletedSession(sessionId: string) {
  for (const delay of [0, 1500, 5000]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    try {
      const counts = await syncSheets(sessionId);
      console.info("Completion export verified", counts);
      return;
    } catch {
      // Never log the Google request, which contains credentials and study data.
    }
  }
  console.error("Completion export failed; run the protected Sheets refresh.");
}

export async function syncNvltFollowUp(sessionId: string) {
  for (const delay of [0, 1500, 5000]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    try {
      const counts = await syncSheets(sessionId, false, true);
      console.info("NVLT follow-up export verified", counts);
      return;
    } catch { /* Do not log credentials or study answers. */ }
  }
  console.error("NVLT follow-up export failed; retry the protected export.");
}

export async function syncLateTelemetry(sessionId: string) {
  for (const delay of [0, 1500, 5000]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    try {
      const counts = await syncSheets(sessionId, false, false, true);
      console.info("Late telemetry export verified", counts);
      return;
    } catch { /* Avoid exposing research data in logs. */ }
  }
  console.error("Late telemetry export failed; retry the protected export.");
}

const lockId = 2110222020;
const lockKey = "frances_export_lock";

// Sheets metadata IDs are unique. Serialize header migrations and session upserts
// across serverless instances, not just within a single Node process.
async function withExportLock<T>(auth: JWT, url: string, work: () => Promise<T>): Promise<T> {
  const value = JSON.stringify({ token: randomUUID(), expires: Date.now() + 240_000 });
  const batch = (requests: unknown[]) => auth.request({ url: url + ":batchUpdate", method: "POST", data: { requests }, timeout: 45000 });
  const remove = (metadataValue: string) => batch([{ deleteDeveloperMetadata: { dataFilter: {
    developerMetadataLookup: { metadataId: lockId, metadataKey: lockKey, metadataValue }
  } } }]);
  let acquired = false;
  for (let attempt = 0; attempt < 5 && !acquired; attempt++) {
    try {
      await batch([{ createDeveloperMetadata: { developerMetadata: {
        metadataId: lockId, metadataKey: lockKey, metadataValue: value, visibility: "PROJECT", location: { spreadsheet: true }
      } } }]);
      acquired = true;
    } catch {
      const existing = await auth.request<{ metadataKey: string; metadataValue: string }>({ url: `${url}/developerMetadata/${lockId}` }).catch(() => null);
      if (existing?.data.metadataKey === lockKey) {
        const lease = JSON.parse(existing.data.metadataValue);
        if (existing.data.metadataValue === value) acquired = true;
        else if (typeof lease.expires === "number" && lease.expires < Date.now()) await remove(existing.data.metadataValue);
      }
      if (!acquired) await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  if (!acquired) throw new Error("Spreadsheet export is busy");
  try { return await work(); }
  finally { await remove(value).catch(() => console.error("Sheets export lock release failed; expires automatically.")); }
}

function sheetsConnection() {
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
  return { auth, url, batch };
}

export function planWideColumnPrune(rows: unknown[][], canonicalHeader: unknown[], sheetId: number) {
  const header = rows[0] ?? [];
  if (header[0] !== "session_id" || new Set(header).size !== header.length) throw new Error("Unexpected Wide headers");
  const canonical = new Set(canonicalHeader);
  const removed = header.flatMap((key, i) => typeof key === "string" && isInactiveWideColumn(key) && !canonical.has(key) &&
    rows.slice(1).every(row => row[i] == null || row[i] === "") ? [i] : []);
  const removedSet = new Set(removed);
  const requests = removed.slice().reverse().map(index => ({ deleteDimension: { range: {
    sheetId, dimension: "COLUMNS", startIndex: index, endIndex: index + 1
  } } }));
  return { requests, removed, expected: rows.map(row => row.filter((_, i) => !removedSet.has(i))) };
}

// Only remove known obsolete and entirely empty columns; leave all other
// cells, rows, and tabs untouched, including columns with historical answers.
export async function pruneWideColumns() {
  const { auth, url, batch } = sheetsConnection();
  return withExportLock(auth, url, async () => {
    const wide = (await loadTabs()).find(tab => tab.title === prefix + "Wide")!;
    const { data } = await auth.request<{ sheets: { properties: Grid }[] }>({ url: url + "?fields=sheets(properties(sheetId,title,gridProperties))" });
    const grid = data.sheets.find(sheet => sheet.properties.title === wide.title)?.properties;
    if (!grid) throw new Error("Wide sheet not found");
    const read = async () => (await auth.request<{ values?: unknown[][] }>({ url: `${url}/values/${wide.title}?valueRenderOption=FORMULA` })).data.values ?? [];
    const before = await read();
    const plan = planWideColumnPrune(before, wide.rows[0], grid.sheetId);
    if (plan.requests.length) await batch(plan.requests);
    const after = await read();
    const width = plan.expected[0].length;
    if (after.length !== plan.expected.length || after.some((row, r) =>
      Array.from({ length: Math.max(width, row.length, plan.expected[r].length) }, (_, c) => (row[c] ?? "") !== (plan.expected[r][c] ?? "")).some(Boolean))) {
      throw new Error("Wide column removal readback mismatch");
    }
    return { removedColumns: plan.removed.length, previousColumns: before[0].length, remainingColumns: after[0].length, participants: after.length - 1 };
  });
}

export function planScoreBackfill(before: unknown[][], canonical: Tab, grid: Grid) {
  const nvlt = canonical.title === prefix + "NVLT";
  if (!nvlt && canonical.title !== prefix + "Recall") throw new Error("Unexpected score tab");
  const scoreColumns = nvlt ? nvltScoreColumns : recallScoreColumns;
  const oldHeader = before[0] ?? [];
  const sourceHeader = canonical.rows[0];
  const identityColumns = ["session_id", ...responseKeys(canonical.title), ...(nvlt ? ["selection_1", "selection_2", "selection_3"] : ["pseudoword", "text"])];
  if (new Set(oldHeader).size !== oldHeader.length || identityColumns.some(key => !oldHeader.includes(key))) throw new Error("Unexpected scoring headers");
  const keyFor = (row: unknown[], header: unknown[]) => rowKey(canonical.title, row, header);
  const source = new Map(canonical.rows.slice(1).map(row => [keyFor(row, sourceHeader), row]));
  const seen = new Set<string>();
  const header = [...oldHeader, ...scoreColumns.filter(key => !oldHeader.includes(key))];
  const expected = [header];
  const requests: unknown[] = [];
  if (header.length > grid.gridProperties.columnCount) requests.push({ appendDimension: { sheetId: grid.sheetId, dimension: "COLUMNS", length: header.length - grid.gridProperties.columnCount } });
  const write = (rowIndex: number, columnIndex: number, value: unknown) => ({ updateCells: {
    start: { sheetId: grid.sheetId, rowIndex, columnIndex }, fields: "userEnteredValue", rows: [{ values: [cell(value)] }]
  } });
  for (const key of scoreColumns) requests.push(write(0, header.indexOf(key), key));
  for (const [i, row] of before.slice(1).entries()) {
    const key = keyFor(row, oldHeader);
    const saved = source.get(key);
    if (seen.has(key) || !saved || identityColumns.some(name => (row[oldHeader.indexOf(name)] ?? "") !== (saved[sourceHeader.indexOf(name)] ?? ""))) throw new Error("Sheet responses differ from Supabase; refusing scoring backfill");
    seen.add(key);
    const projected = [...row];
    for (const name of scoreColumns) {
      const index = header.indexOf(name);
      const value = saved[sourceHeader.indexOf(name)];
      projected[index] = value;
      requests.push(write(i + 1, index, value));
    }
    expected.push(projected);
  }
  if (seen.size !== source.size) throw new Error("Sheet is missing saved responses; refusing scoring backfill");
  return { requests, expected };
}

export async function backfillResponseScores() {
  const { auth, url, batch } = sheetsConnection();
  return withExportLock(auth, url, async () => {
    const tabs = (await loadTabs()).filter(tab => [prefix + "NVLT", prefix + "Recall"].includes(tab.title));
    const { data } = await auth.request<{ sheets: { properties: Grid }[] }>({ url: url + "?fields=sheets(properties(sheetId,title,gridProperties))" });
    const plans = [];
    for (const tab of tabs) {
      const grid = data.sheets.find(sheet => sheet.properties.title === tab.title)?.properties;
      if (!grid) throw new Error("Score sheet not found");
      const read = async () => (await auth.request<{ values?: unknown[][] }>({ url: `${url}/values/${tab.title}?valueRenderOption=UNFORMATTED_VALUE` })).data.values ?? [];
      plans.push({ tab, read, plan: planScoreBackfill(await read(), tab, grid) });
    }
    await batch(plans.flatMap(({ plan }) => plan.requests));
    const counts: Record<string, { questions: number; scoredSelections: number }> = {};
    for (const { tab, read, plan } of plans) {
      const after = await read();
      if (after.length !== plan.expected.length || after.some((row, r) =>
        Array.from({ length: Math.max(row.length, plan.expected[r].length) }, (_, c) => (row[c] ?? "") !== (plan.expected[r][c] ?? "")).some(Boolean))) throw new Error("Score backfill readback mismatch: " + tab.title);
      const columns = tab.title === prefix + "NVLT" ? nvltScoreColumns : recallScoreColumns;
      counts[tab.title] = { questions: after.length - 1, scoredSelections: after.slice(1).reduce((count, row) => count + columns.filter(key => typeof row[after[0].indexOf(key)] === "boolean").length, 0) };
    }
    return counts;
  });
}

export function planNvltMetadataMove(participants: unknown[][], nvlt: unknown[][], canonical: Tab, participantGrid: Grid, nvltGrid: Grid) {
  const participantHeader = participants[0] ?? [];
  const nvltHeader = nvlt[0] ?? [];
  for (const header of [participantHeader, nvltHeader]) {
    if (header[0] !== "session_id" || new Set(header).size !== header.length) throw new Error("Unexpected NVLT metadata headers");
  }
  const fields = ["nvlt_follow_up", "nvlt_completed"];
  const header = [...participantHeader, ...fields.filter(key => !participantHeader.includes(key))];
  const byId = new Map(canonical.rows.slice(1).map(row => [row[0], row]));
  const expectedParticipants = [header];
  const requests: unknown[] = [];
  const seen = new Set<unknown>();
  if (header.length > participantGrid.gridProperties.columnCount) requests.push({ appendDimension: { sheetId: participantGrid.sheetId, dimension: "COLUMNS", length: header.length - participantGrid.gridProperties.columnCount } });
  const write = (rowIndex: number, columnIndex: number, value: unknown) => requests.push({ updateCells: {
    start: { sheetId: participantGrid.sheetId, rowIndex, columnIndex }, fields: "userEnteredValue", rows: [{ values: [cell(value)] }]
  } });
  for (const key of fields) write(0, header.indexOf(key), key);
  for (const [i, row] of participants.slice(1).entries()) {
    const saved = byId.get(row[0]);
    if (!saved || seen.has(row[0])) throw new Error("Participant metadata does not match Supabase");
    seen.add(row[0]);
    const projected = [...row];
    for (const key of fields) {
      const value = saved[canonical.rows[0].indexOf(key)];
      const col = header.indexOf(key);
      projected[col] = value;
      write(i + 1, col, value);
    }
    expectedParticipants.push(projected);
  }
  const oldFields = ["follow_up", "nvlt_completed"];
  for (const row of nvlt.slice(1)) {
    const saved = byId.get(row[0]);
    if (!saved || !seen.has(row[0]) || oldFields.some((key, i) => nvltHeader.includes(key) && row[nvltHeader.indexOf(key)] !== saved[canonical.rows[0].indexOf(fields[i])])) throw new Error("NVLT metadata differs from Supabase; refusing column removal");
  }
  const removed = oldFields.flatMap(key => nvltHeader.includes(key) ? [nvltHeader.indexOf(key)] : []).sort((a, b) => b - a);
  for (const index of removed) requests.push({ deleteDimension: { range: { sheetId: nvltGrid.sheetId, dimension: "COLUMNS", startIndex: index, endIndex: index + 1 } } });
  return { requests, expectedParticipants, expectedNvlt: nvlt.map(row => row.filter((_, i) => !removed.includes(i))), removed: removed.length };
}

export async function moveNvltMetadata() {
  const { auth, url, batch } = sheetsConnection();
  return withExportLock(auth, url, async () => {
    const canonical = (await loadTabs()).find(tab => tab.title === prefix + "Participants")!;
    const { data } = await auth.request<{ sheets: { properties: Grid }[] }>({ url: url + "?fields=sheets(properties(sheetId,title,gridProperties))" });
    const p = data.sheets.find(s => s.properties.title === prefix + "Participants")?.properties;
    const n = data.sheets.find(s => s.properties.title === prefix + "NVLT")?.properties;
    if (!p || !n) throw new Error("NVLT metadata sheets not found");
    const read = async (title: string) => (await auth.request<{ values?: unknown[][] }>({ url: `${url}/values/${title}?valueRenderOption=UNFORMATTED_VALUE` })).data.values ?? [];
    const plan = planNvltMetadataMove(await read(p.title), await read(n.title), canonical, p, n);
    await batch(plan.requests);
    for (const [title, expected] of [[p.title, plan.expectedParticipants], [n.title, plan.expectedNvlt]] as const) {
      const actual = await read(title);
      if (actual.length !== expected.length || actual.some((row, r) => Array.from({ length: Math.max(row.length, expected[r].length) }, (_, c) => (row[c] ?? "") !== (expected[r][c] ?? "")).some(Boolean))) throw new Error("Metadata move readback mismatch: " + title);
    }
    return { participants: plan.expectedParticipants.length - 1, nvltQuestions: plan.expectedNvlt.length - 1, removedColumns: plan.removed };
  });
}

export async function removeNvltItemKey() {
  const { auth, url, batch } = sheetsConnection();
  return withExportLock(auth, url, async () => {
    const title = prefix + "NVLT";
    const { data } = await auth.request<{ sheets: { properties: Grid }[] }>({ url: url + "?fields=sheets(properties(sheetId,title,gridProperties))" });
    const grid = data.sheets.find(s => s.properties.title === title)?.properties;
    if (!grid) throw new Error("NVLT sheet not found");
    const read = async () => (await auth.request<{ values?: unknown[][] }>({ url: `${url}/values/${title}?valueRenderOption=UNFORMATTED_VALUE` })).data.values ?? [];
    const before = await read();
    const header = before[0] ?? [];
    const index = header.indexOf("item_key");
    if (header[0] !== "session_id" || new Set(header).size !== header.length || responseKeys(title).some(key => !header.includes(key))) throw new Error("Unexpected NVLT headers");
    const seen = new Set<string>();
    for (const row of before.slice(1)) {
      const key = rowKey(title, row, header);
      if (seen.has(key) || (index >= 0 && row[index] !== `${row[header.indexOf("level")]}:${row[header.indexOf("question_order")]}`)) throw new Error("NVLT item key mismatch");
      seen.add(key);
    }
    if (index < 0) return { questions: before.length - 1, removedColumns: 0 };
    await batch([{ deleteDimension: { range: { sheetId: grid.sheetId, dimension: "COLUMNS", startIndex: index, endIndex: index + 1 } } }]);
    const after = await read();
    const expected = before.map(row => row.filter((_, i) => i !== index));
    if (after.length !== expected.length || after.some((row, r) => Array.from({ length: Math.max(row.length, expected[r].length) }, (_, c) => (row[c] ?? "") !== (expected[r][c] ?? "")).some(Boolean))) throw new Error("NVLT item key removal readback mismatch");
    return { questions: after.length - 1, removedColumns: 1 };
  });
}

export async function removeEmptyLegacyQuestionnaireColumns() {
  const { auth, url, batch } = sheetsConnection();
  return withExportLock(auth, url, async () => {
    const title = prefix + "Questionnaire";
    const { data } = await auth.request<{ sheets: { properties: Grid }[] }>({ url: url + "?fields=sheets(properties(sheetId,title,gridProperties))" });
    const grid = data.sheets.find(s => s.properties.title === title)?.properties;
    if (!grid) throw new Error("Questionnaire sheet not found");
    const read = async () => (await auth.request<{ values?: unknown[][] }>({ url: `${url}/values/${title}?valueRenderOption=FORMULA` })).data.values ?? [];
    const before = await read();
    const expectedHeader = ["session_id", ...questionnaire];
    const header = before[0] ?? [];
    if (expectedHeader.some((key, i) => header[i] !== key) || header.slice(expectedHeader.length).some(key => key !== "" && key !== "languageProfiles") || before.slice(1).some(row => row.slice(expectedHeader.length).some(value => value != null && value !== ""))) throw new Error("Refusing to remove nonempty or unrecognized questionnaire columns");
    const count = header.length - expectedHeader.length;
    if (count > 0) await batch([{ deleteDimension: { range: { sheetId: grid.sheetId, dimension: "COLUMNS", startIndex: expectedHeader.length, endIndex: header.length } } }]);
    const after = await read();
    const expected = before.map(row => row.slice(0, expectedHeader.length));
    if (after.length !== expected.length || after[0].length !== expectedHeader.length || after.some((row, r) => Array.from({ length: Math.max(row.length, expected[r].length) }, (_, c) => (row[c] ?? "") !== (expected[r][c] ?? "")).some(Boolean))) throw new Error("Questionnaire header repair readback mismatch");
    return { removedColumns: count, participants: after.length - 1 };
  });
}

const managedTitles = ["Participants", "Questionnaire", "Languages", ...phases.map(([name]) => name), "Wide", "NVLT"].map(name => prefix + name);

async function assertBotSession(sessionId: string) {
  const { data, error } = await getSupabaseClient().from("sessions").select("id,device").eq("id", sessionId).maybeSingle();
  if (error || !data || data.device?.automatedTest !== true) throw new Error("Refusing operation on a session not explicitly marked as a bot");
}

export async function verifyBotSheets(sessionId: string) {
  await assertBotSession(sessionId);
  const { auth, url } = sheetsConnection();
  return withExportLock(auth, url, async () => {
    const tabs = await loadTabs(sessionId);
    const { data } = await auth.request<{ valueRanges: { values?: unknown[][] }[] }>({ url: `${url}/values:batchGet?valueRenderOption=UNFORMATTED_VALUE&${tabs.map(tab => "ranges=" + tab.title).join("&")}` });
    const counts: Record<string, number> = {};
    for (const [i, tab] of tabs.entries()) {
      const actual = data.valueRanges[i]?.values ?? [];
      const header = actual[0] ?? [];
      const expectedHeader = tab.rows[0];
      const rows = actual.slice(1).filter(row => row[0] === sessionId);
      const byKey = new Map(rows.map(row => [rowKey(tab.title, row, header), row]));
      if (header[0] !== "session_id" || expectedHeader.some(key => !header.includes(key)) || rows.length !== tab.rows.length - 1 || byKey.size !== rows.length) throw new Error("Bot sheet schema or row count mismatch: " + tab.title);
      for (const row of tab.rows.slice(1)) {
        const saved = byKey.get(rowKey(tab.title, row, expectedHeader));
        if (!saved || row.some((value, j) => {
          const normalized = value != null && typeof value === "object" ? JSON.stringify(value) : value;
          return (normalized ?? "") !== (saved[header.indexOf(expectedHeader[j])] ?? "");
        })) throw new Error("Bot sheet value mismatch: " + tab.title);
      }
      counts[tab.title] = rows.length;
    }
    return counts;
  });
}

export async function cleanupBotRun(sessionId: string) {
  const { auth, url, batch } = sheetsConnection();
  return withExportLock(auth, url, async () => {
    await assertBotSession(sessionId);
    const db = getSupabaseClient();
    const { data } = await auth.request<{ sheets: { properties: Grid }[] }>({ url: url + "?fields=sheets(properties(sheetId,title,gridProperties))" });
    const grids = data.sheets.map(s => s.properties).filter(grid => managedTitles.includes(grid.title));
    const read = async (title: string) => (await auth.request<{ values?: unknown[][] }>({ url: `${url}/values/${title}?valueRenderOption=FORMULA` })).data.values ?? [];
    const plans = [];
    const requests: unknown[] = [];
    for (const grid of grids) {
      const before = await read(grid.title);
      if (before[0]?.[0] !== "session_id") throw new Error("Unexpected cleanup header: " + grid.title);
      const rows = before.flatMap((row, i) => i > 0 && row[0] === sessionId ? [i] : []);
      if (grid.title === prefix + "Participants" && rows.some(i => before[i][before[0].indexOf("automated_test")] !== true)) throw new Error("Sheet bot flag mismatch");
      for (const i of rows.slice().reverse()) requests.push({ deleteDimension: { range: { sheetId: grid.sheetId, dimension: "ROWS", startIndex: i, endIndex: i + 1 } } });
      plans.push({ title: grid.title, expected: before.filter((_, i) => !rows.includes(i)), removed: rows.length });
    }
    // Hold the export lock until the marked session has been removed from both systems.
    if (requests.length) await batch(requests);
    for (const plan of plans) {
      const after = await read(plan.title);
      if (after.length !== plan.expected.length || after.some((row, r) => Array.from({ length: Math.max(row.length, plan.expected[r].length) }, (_, c) => (row[c] ?? "") !== (plan.expected[r][c] ?? "")).some(Boolean))) throw new Error("Bot cleanup readback mismatch: " + plan.title);
    }
    const deleted = await db.from("sessions").delete().eq("id", sessionId).eq("device->>automatedTest", "true").select("id");
    if (deleted.error || deleted.data?.length !== 1) throw new Error("Bot session deletion failed");
    for (const table of ["sessions", ...phases.map(([, table]) => table), "nvlt_responses"]) {
      const result = await db.from(table).select("*", { count: "exact", head: true }).eq(table === "sessions" ? "id" : "session_id", sessionId);
      if (result.error || result.count !== 0) throw new Error("Bot cleanup database verification failed: " + table);
    }
    return { deletedSessions: 1, removedSheetRows: Object.fromEntries(plans.map(plan => [plan.title, plan.removed])) };
  });
}

export async function syncSheets(sessionId?: string, backfill = false, nvltOnly = false, telemetryOnly = false, questionnaireOnly = false) {
  const { auth, url, batch } = sheetsConnection();
  return withExportLock(auth, url, async () => {
  if (sessionId && backfill) throw new Error("Invalid export mode");
  if (nvltOnly && (!sessionId || backfill)) throw new Error("Invalid NVLT export mode");
  if (telemetryOnly && (!sessionId || backfill || nvltOnly)) throw new Error("Invalid telemetry export mode");
  if (questionnaireOnly && (sessionId || backfill || nvltOnly || telemetryOnly)) throw new Error("Invalid questionnaire export mode");
  let tabs = await loadTabs(sessionId);
  if (questionnaireOnly) tabs = tabs.filter(tab => [prefix + "Participants", prefix + "Questionnaire", prefix + "Languages", prefix + "Wide"].includes(tab.title));
  if (backfill) tabs = tabs.filter(tab => [prefix + "Participants", prefix + "Questionnaire", prefix + "Wide"].includes(tab.title));
  if (nvltOnly) tabs = tabs.filter(tab => [prefix + "Participants", prefix + "Wide", prefix + "NVLT"].includes(tab.title));
  if (telemetryOnly) tabs = tabs.filter(tab => [prefix + "Telemetry", prefix + "Wide"].includes(tab.title));
  const canonicalHeaders = new Map(tabs.map(tab => [tab.title, tab.rows[0]]));
  const incremental = Boolean(sessionId || backfill);
  const { data } = await auth.request<{ sheets: { properties: Grid }[] }>({
    url: url + "?fields=sheets(properties(sheetId,title,gridProperties))"
  });
  const grids = new Map(data.sheets.map(s => [s.properties.title, s.properties]));
  const existing = tabs.filter(tab => grids.has(tab.title));
  if (questionnaireOnly) {
    // This migration changes questionnaire presentation, not the experimental
    // results. Refuse to replace Wide if any existing non-questionnaire value differs.
    const wide = existing.find(tab => tab.title === prefix + "Wide");
    if (wide) {
      const { data: current } = await auth.request<{ values?: unknown[][] }>({ url: `${url}/values/${wide.title}?valueRenderOption=UNFORMATTED_VALUE` });
      const old = current.values ?? [];
      const source = new Map(wide.rows.slice(1).map(row => [row[0], row]));
      const canonical = new Map(wide.rows[0].map((key, i) => [key, i]));
      for (const row of old.slice(1)) {
        const saved = source.get(row[0]);
        if (!saved || row.some((value, i) => {
          const key = old[0]?.[i];
          if (typeof key === "string" && key.startsWith("questionnaire_")) return false;
          return (value ?? "") !== (saved[canonical.get(key) ?? -1] ?? "");
        })) throw new Error("Wide contains different non-questionnaire values; refusing migration");
      }
    }
  }
  const existingRows = new Map<string, unknown[][]>();
  const fullHeaders = new Map<string, unknown[]>();
  if (existing.length) {
    const ranges = existing.flatMap(tab => ["ranges=" + tab.title + "!1:1", "ranges=" + tab.title + "!A:F"]).join("&");
    const headers = await auth.request<{ valueRanges: { values?: string[][] }[] }>({
      url: url + "/values:batchGet?" + ranges
    });
    const stride = 2;
    if (headers.data.valueRanges.length !== existing.length * stride ||
      existing.some((tab, i) => {
        const header = headers.data.valueRanges[i * stride].values?.[0] ?? [];
        return header[0] !== "session_id" || responseKeys(tab.title).some(key => !header.includes(key)) || (incremental && common.slice(1).every(key => header.includes(key)));
      })) {
      throw new Error("Unexpected spreadsheet headers");
    }
    existing.forEach((tab, i) => existingRows.set(tab.title, headers.data.valueRanges[i * stride + 1].values ?? []));
    existing.forEach((tab, i) => fullHeaders.set(tab.title, headers.data.valueRanges[i * stride].values?.[0] ?? []));
    if (incremental) {
      tabs = tabs.map(tab => alignSessionTab(tab, fullHeaders.get(tab.title) ?? []));
    } else {
      // Full refresh replaces only reserved tabs. Fail closed if any row in
      // Sheets is missing from the authoritative database snapshot.
      for (const tab of existing) {
        const key = (row: unknown[], header: unknown[]) => rowKey(tab.title, row, header);
        const keys = new Set(tab.rows.slice(1).map(row => key(row, tab.rows[0])));
        const oldHeader = fullHeaders.get(tab.title) ?? [];
        const stale = (existingRows.get(tab.title) ?? []).slice(1).some(row => row[0] &&
          !keys.has(key(row, oldHeader)));
        if (stale) throw new Error("Spreadsheet rows are missing from Supabase; refusing refresh");
      }
    }
  }
  const ids = new Set(data.sheets.map(s => s.properties.sheetId));
  let nextId = 1;
  const requests: unknown[] = [];
  const backfillVerification = new Map<string, Map<unknown, number[]>>();
  for (const tab of tabs) {
    let grid = grids.get(tab.title);
    if (!grid) {
      while (ids.has(nextId)) nextId++;
      grid = { sheetId: nextId++, title: tab.title, gridProperties: {
        rowCount: tab.rows.length, columnCount: tab.rows[0].length
      } };
      requests.push({ addSheet: { properties: grid } });
    }
    if (backfill || (nvltOnly && tab.title !== prefix + "NVLT") || (telemetryOnly && tab.title === prefix + "Wide")) {
      const result = backfillRequests(tab, grid, existingRows.get(tab.title) ?? [], canonicalHeaders.get(tab.title)!, fullHeaders.get(tab.title) ?? [], nvltOnly, telemetryOnly);
      requests.push(...result.requests);
      backfillVerification.set(tab.title, result.verify);
    } else requests.push(...(sessionId
      ? sessionRequests(tab, grid, existingRows.get(tab.title) ?? [], sessionId, telemetryOnly)
      : refreshRequests(tab, grid)));
  }
  await batch(requests);
  const ranges = tabs.map(tab => "ranges=" + tab.title).join("&");
  const readback = await auth.request<{ valueRanges: { values?: unknown[][] }[] }>({
    url: url + "/values:batchGet?valueRenderOption=UNFORMATTED_VALUE&" + ranges
  });
  for (const [i, tab] of tabs.entries()) {
    if (backfillVerification.has(tab.title)) {
      const actual = readback.data.valueRanges[i]?.values ?? [];
      const byId = new Map(actual.slice(1).map(row => [row[0], row]));
      const same = (value: unknown, actual: unknown) => (value != null && typeof value === "object" ? JSON.stringify(value) : value ?? "") === (actual ?? "");
      if (tab.rows[0].some((v, col) => !same(v, actual[0]?.[col])) || tab.rows.slice(1).some(row => {
        const saved = byId.get(row[0]);
        return !saved || backfillVerification.get(tab.title)?.get(row[0])?.some(col => !same(row[col], saved[col]));
      })) throw new Error("Sheets backfill readback mismatch: " + tab.title);
      continue;
    }
    const actual = readback.data.valueRanges[i]?.values?.filter((row, index) =>
      !sessionId || index === 0 || row[0] === sessionId);
    if (telemetryOnly && tab.title === prefix + "Telemetry") {
      const eventIndex = tab.rows[0].indexOf("id");
      const byEvent = new Map(actual?.slice(1).map(row => [String(row[eventIndex]), row]));
      const same = (value: unknown, actual: unknown) => (value != null && typeof value === "object" ? JSON.stringify(value) : value ?? "") === (actual ?? "");
      if (actual?.length !== tab.rows.length || tab.rows[0].some((v, c) => !same(v, actual?.[0]?.[c])) ||
          tab.rows.slice(1).some(row => { const saved = byEvent.get(String(row[eventIndex])); return !saved || row.some((v, c) => !same(v, saved[c])); })) {
        throw new Error("Telemetry readback mismatch");
      }
      continue;
    }
    // Sheets omits trailing empty cells. Compare false and zero without coercion.
    if (actual?.length !== tab.rows.length || actual?.[0]?.length !== tab.rows[0].length || tab.rows.some((row, r) =>
      row.some((value, c) => {
        const expected = value != null && typeof value === "object" ? JSON.stringify(value) : value;
        return (actual[r]?.[c] ?? "") !== (expected ?? "");
      })
    )) throw new Error("Sheets readback mismatch: " + tab.title);
  }
  console.info("Sheets readback verified", {
    questionnaires: tabs[0].rows.slice(1).filter(row => row[tabs[0].rows[0].indexOf("submittedAt")]).length
  });
  return Object.fromEntries(tabs.map(tab => [tab.title, tab.rows.length - 1]));
  });
}
