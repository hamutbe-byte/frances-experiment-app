import assert from "node:assert/strict";
import { JWT } from "google-auth-library";
import { GET } from "@/app/api/cron/sheets/route";
import { alignSessionTab, backfillRequests, makeTabs, planNvltMetadataMove, planScoreBackfill, planWideColumnPrune, scoreRecall, sessionRequests, syncSheets } from "@/lib/sheets";
import { getNvltCorrectSelections, scoreNvltSelections } from "@/lib/nvlt-scoring";
import { getAllNvltLevels } from "@/lib/nvlt";
import { flushAnswers, queueAnswer } from "@/lib/answer-writes";

async function test() {
  assert.equal(scoreRecall("  PSEUDO  ", "pseudo"), true);
  assert.equal(scoreRecall("pseudoo", "pseudo"), false);
  assert.equal(scoreRecall("", "pseudo"), false);
  assert.equal(scoreRecall("pseudo", undefined), undefined);
  assert.deepEqual(scoreNvltSelections("nvlt-version-b", "1000", 1, [5, 1, null]), [true, false, false]);
  assert.deepEqual(scoreNvltSelections("B", "2000", 10, [4, 5, 2]), [true, true, true]);
  assert.deepEqual(scoreNvltSelections("unknown", "1000", 1, [5, 4, 3]), [undefined, undefined, undefined]);
  for (const level of getAllNvltLevels()) for (const question of level.questions) {
    const key = getNvltCorrectSelections("nvlt-version-b", level.id, question.order)!;
    assert.equal(key.length, question.prompts.length);
    assert.equal(new Set(key).size, key.length);
    assert.ok(key.every(value => value >= 1 && value <= question.words.length));
  }
  const wideHeader = ["session_id", "nvlt_3000_01_selection_01", "questionnaire_date_of_birth", "questionnaire_language_04_language", "questionnaire_language_01_country_months", "manual_column", "nvlt_4000_01_selection_01"];
  const previousLevels = process.env.NEXT_PUBLIC_NVLT_ACTIVE_LEVELS;
  process.env.NEXT_PUBLIC_NVLT_ACTIVE_LEVELS = "1000,2000";
  const plan = planWideColumnPrune([wideHeader, ["test", "", "1990-01-01", "", 0, "", ""]], ["session_id", "nvlt_4000_01_selection_01"], 7);
  assert.deepEqual(plan.removed, [1]);
  assert.deepEqual(plan.expected[1], ["test", "1990-01-01", "", 0, "", ""]);
  assert.deepEqual(plan.requests[0].deleteDimension.range, { sheetId: 7, dimension: "COLUMNS", startIndex: 1, endIndex: 2 });
  if (previousLevels === undefined) delete process.env.NEXT_PUBLIC_NVLT_ACTIVE_LEVELS;
  else process.env.NEXT_PUBLIC_NVLT_ACTIVE_LEVELS = previousLevels;
  let attempts = 0;
  queueAnswer("test", async () => { if (!attempts++) throw new Error("temporary failure"); });
  await flushAnswers("test");
  await flushAnswers("test");
  assert.equal(attempts, 2);
  const tabs = makeTabs([{ id: "test", questionnaire: { nvlt: { questions: [] } } }],
    [[{ session_id: "test", trial_index: 1 }, { session_id: "test", trial_index: 2 }], [], [], [], [], []]);
  assert.ok(!tabs[0].rows[0].includes("nvlt"));
  const learning = tabs.find(tab => tab.title === "Frances_Learning")!;
  const requests = sessionRequests(learning, {
    sheetId: 2, title: learning.title, gridProperties: { rowCount: 5, columnCount: 20 }
  }, [learning.rows[0], ["other"], learning.rows[1]], "test") as Record<string, any>[];
  assert.equal(requests[1].updateCells.start.rowIndex, 2);
  assert.equal(requests[2].appendCells.rows.length, 1);
  const aligned = alignSessionTab({ title: "Frances_Wide", rows: [["session_id", "a", "c"], ["test", 0, false]] }, ["session_id", "b", "a"]);
  assert.deepEqual(aligned.rows, [["session_id", "b", "a", "c"], ["test", undefined, 0, false]]);
  const wideRequests = sessionRequests(aligned, { sheetId: 7, title: "Frances_Wide", gridProperties: { rowCount: 3, columnCount: 4 } }, [aligned.rows[0], ["test", "other"]], "test") as Record<string, any>[];
  assert.equal(wideRequests[1].updateCells.start.rowIndex, 1);
  assert.ok(!wideRequests.some(r => r.appendCells));
  const migrated = backfillRequests({ title: "Frances_Participants", rows: [["session_id", "age", "firstName"], ["test", 99, "New"]] },
    { sheetId: 7, title: "Frances_Participants", gridProperties: { rowCount: 4, columnCount: 3 } },
    [["session_id", "age"], ["test", 20], ["retained", 30]], ["session_id", "age", "firstName"], ["session_id", "age"]);
  assert.deepEqual(migrated.verify.get("test"), [2]);
  assert.ok(!migrated.requests.some((request: any) => request.deleteDimension || request.updateCells?.range));
  const secret = "x".repeat(40);
  process.env.CRON_SECRET = secret;
  process.env.SUPABASE_URL = "https://example.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "dummy";
  process.env.GOOGLE_SHEETS_ID = "dummy";
  process.env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({ client_email: "test@example.invalid", private_key: "dummy" });
  const endpoint = "http://localhost/api/cron/sheets";
  assert.equal((await GET(new Request(endpoint))).status, 401);
  const wrong = { authorization: "Bearer " + "z".repeat(40) };
  assert.equal((await GET(new Request(endpoint, { headers: wrong }))).status, 401);

  let populated = true;
  let conflict = false;
  let mismatch = false;
  const grids = new Map();
  const cells = new Map();
  let lock: { metadataKey: string; metadataValue: string } | null = null;
  global.fetch = async url => {
    const table = new URL(String(url)).pathname.split("/").at(-1);
    const session = { id: "test", study_slug: "frances-2020", version_id: "v1", status: "complete", completed_at: "2026-01-01",
      recall_prompt_order: [1], matching_trial_order: [1], device: { automatedTest: true, editModeDeployment: false },
      questionnaire: { firstName: "PRIVATE", lastName: "EXAMPLE", email: "hidden@example.invalid", age: 27, countryOfBirth: "IL", immigrationCountry: "not_applicable", hasAttentionDisorder: true, hasVisionProblem: false, submittedAt: "2026-01-01", languageProfiles: [{ language: "עברית", countryYears: 27 }, { language: "English", countryYears: 2 }],
        nvlt: { version: "B", submittedAt: "2026-01-02", followUp: true, questions: [{ level: "1000", order: 1, durationMs: 800, selections: [1, 2, 3] }] } } };
    const response = { session_id: "test", trial_index: 1, picture_id: "PICTURE_229", prompt_index: 1, pseudoword: "pseudo", text: "=1+1", shown_sequence: [0, 1], response_sequence: [0, 1],
      id: 1, created_at: "2026-01-01", stage: "learning", event_type: "resize", payload: { width: 1280 } };
    const rows = !populated ? [] : table === "sessions" ? [session] : [response];
    return Response.json(rows, { headers: { "content-range": "0-0/" + rows.length } });
  };
  function values(title: string) {
    return (cells.get(title) ?? []).map((row: { values: { userEnteredValue?: object }[] }) =>
      row.values.map(cell => Object.values(cell.userEnteredValue ?? {})[0] ?? ""));
  }
  Object.assign(JWT.prototype, {
    async request({ url, data }: { url: string; data: { requests: Record<string, any>[] } }) {
      if (url.includes("UNFORMATTED_VALUE")) {
        const valueRanges = new URL(url).searchParams.getAll("ranges").map(title => ({ values: values(title) }));
        if (mismatch) valueRanges[0].values[1][13] = 99;
        return { data: { valueRanges } };
      }
      if (url.includes("values:batchGet")) {
        return { data: { valueRanges: new URL(url).searchParams.getAll("ranges").map(range => {
          const [title, coords] = range.split("!");
          const rows = values(title);
          return { values: conflict ? [["other"]] : coords === "1:1" ? rows.slice(0, 1) : rows.map((row: unknown[]) => row.slice(0, 6)) };
        }) } };
      }
      if (url.includes("/developerMetadata/")) return { data: lock };
      if (!data) return { data: { sheets: Array.from(grids.values(), properties => ({ properties })) } };
      for (const { addSheet, updateCells, appendCells, appendDimension, createDeveloperMetadata, deleteDeveloperMetadata } of data.requests) {
        if (createDeveloperMetadata) {
          if (lock) throw Error("Lock already exists");
          lock = createDeveloperMetadata.developerMetadata;
        }
        if (deleteDeveloperMetadata && lock?.metadataValue === deleteDeveloperMetadata.dataFilter.developerMetadataLookup.metadataValue) lock = null;
        if (addSheet) {
          assert.ok(!grids.has(addSheet.properties.sheetId));
          grids.set(addSheet.properties.sheetId, addSheet.properties);
        }
        if (appendDimension) {
          const grid = grids.get(appendDimension.sheetId);
          grid.gridProperties[appendDimension.dimension === "ROWS" ? "rowCount" : "columnCount"] += appendDimension.length;
        }
        if (updateCells) {
          const grid = grids.get((updateCells.range ?? updateCells.start).sheetId);
          if (updateCells.range) {
            assert.deepEqual(updateCells.range, { sheetId: grid.sheetId, startRowIndex: 0, startColumnIndex: 0, endRowIndex: grid.gridProperties.rowCount, endColumnIndex: grid.gridProperties.columnCount });
            cells.set(grid.title, updateCells.rows);
          } else {
            const rows = cells.get(grid.title) ?? [];
            const index = updateCells.start.rowIndex;
            const previous = rows[index]?.values ?? [];
            const next = [...previous];
            updateCells.rows[0].values.forEach((value: unknown, i: number) => { next[updateCells.start.columnIndex + i] = value; });
            rows[index] = { values: next };
            cells.set(grid.title, rows);
          }
        }
        if (appendCells) {
          const title = grids.get(appendCells.sheetId).title;
          cells.set(title, [...(cells.get(title) ?? []), ...appendCells.rows]);
        }
      }
    }
  });
  const result = await GET(new Request(endpoint, { headers: { authorization: "Bearer " + secret } }));
  assert.equal(result.status, 200);
  assert.equal(grids.size, 11);
  const participant = values("Frances_Participants");
  assert.ok(!participant[0].includes("firstName"));
  assert.ok(!participant[0].includes("lastName"));
  assert.ok(!JSON.stringify([...cells.values()]).includes("hidden@example.invalid"));
  const wide = values("Frances_Wide");
  assert.equal(wide.length, 2);
  assert.equal(wide[1][wide[0].indexOf("questionnaire_first_name")], "PRIVATE");
  assert.equal(wide[1][wide[0].indexOf("telemetry_event_01_payload_width")], 1280);
  assert.equal(participant[1][participant[0].indexOf("nvlt_follow_up")], true);
  assert.equal(participant[1][participant[0].indexOf("nvlt_completed")], true);
  assert.ok(!values("Frances_NVLT")[0].includes("follow_up"));
  assert.ok(!values("Frances_NVLT")[0].includes("nvlt_completed"));
  assert.ok(values("Frances_Matching")[1][values("Frances_Matching")[0].indexOf("display_word")]);
  const recall = cells.get("Frances_Recall")[1].values;
  assert.equal(participant[1][participant[0].indexOf("automated_test")], true);
  assert.deepEqual(recall[3].userEnteredValue, { stringValue: "=1+1" });
  const questionnaire = values("Frances_Questionnaire");
  assert.deepEqual(questionnaire[0].slice(0, 5), ["session_id", "firstName", "lastName", "age", "gender"]);
  assert.equal(questionnaire[1][questionnaire[0].indexOf("firstName")], "PRIVATE");
  assert.equal(questionnaire[1][questionnaire[0].indexOf("lastName")], "EXAMPLE");
  assert.equal(questionnaire[1][questionnaire[0].indexOf("countryOfBirth")], "ישראל");
  assert.equal(questionnaire[1][questionnaire[0].indexOf("immigrationCountry")], "לא רלוונטי");
  assert.equal(questionnaire[1][questionnaire[0].indexOf("hasAttentionDisorder")], "yes");
  assert.equal(questionnaire[1][questionnaire[0].indexOf("hasVisionProblem")], "no");
  for (const key of ["dateOfBirth", "educationLevel", "cultures", "languageProfiles"]) assert.ok(!questionnaire[0].includes(key));
  const languages = values("Frances_Languages");
  assert.equal(languages.length, 3);
  assert.equal(languages[2][languages[0].indexOf("profile_index")], 2);
  assert.equal(languages[2][languages[0].indexOf("countryYears")], 2);
  assert.ok(!languages[0].includes("countryMonths"));
  assert.equal(questionnaire[1][questionnaire[0].indexOf("age")], 27);
  assert.equal(values("Frances_NVLT")[1][values("Frances_NVLT")[0].indexOf("duration_seconds")], 0.8);
  const scoredNvlt = values("Frances_NVLT");
  assert.ok(!scoredNvlt[0].includes("item_key"));
  const nvltComposite = { title: "Frances_NVLT", rows: [["session_id", "level", "question_order"], ["test", "1000", 1], ["test", "2000", 1]] };
  const compositeRequests = sessionRequests(nvltComposite, { sheetId: 10, title: nvltComposite.title, gridProperties: { rowCount: 3, columnCount: 3 } }, [nvltComposite.rows[0], ["test", "1000", "1"], ["test", "2000", "1"]], "test") as Record<string, any>[];
  assert.equal(compositeRequests[1].updateCells.start.rowIndex, 1);
  assert.equal(compositeRequests[2].updateCells.start.rowIndex, 2);
  assert.ok(!compositeRequests.some(r => r.appendCells));
  const oldParticipants = participant.map((row: unknown[]) => row.slice(0, -1));
  const oldNvlt = scoredNvlt.map((row: unknown[], i: number) => [...row, ...(i ? [true, true] : ["follow_up", "nvlt_completed"])]);
  const move = planNvltMetadataMove(oldParticipants, oldNvlt, { title: "Frances_Participants", rows: participant }, { sheetId: 1, title: "Frances_Participants", gridProperties: { rowCount: 2, columnCount: oldParticipants[0].length } }, { sheetId: 2, title: "Frances_NVLT", gridProperties: { rowCount: 2, columnCount: oldNvlt[0].length } });
  assert.deepEqual(move.expectedParticipants, participant);
  assert.deepEqual(move.expectedNvlt, scoredNvlt);
  assert.equal(move.removed, 2);
  assert.deepEqual(scoredNvlt[1].slice(-3), [false, false, true]);
  const legacyNvlt = scoredNvlt.map((row: unknown[]) => row.slice(0, -3));
  const scorePlan = planScoreBackfill(legacyNvlt, { title: "Frances_NVLT", rows: scoredNvlt }, { sheetId: 10, title: "Frances_NVLT", gridProperties: { rowCount: 2, columnCount: legacyNvlt[0].length } });
  assert.deepEqual(scorePlan.expected, scoredNvlt);
  const wrongNvlt = legacyNvlt.map((row: unknown[]) => [...row]);
  wrongNvlt[1][5] = 6;
  assert.throws(() => planScoreBackfill(wrongNvlt, { title: "Frances_NVLT", rows: scoredNvlt }, { sheetId: 10, title: "Frances_NVLT", gridProperties: { rowCount: 2, columnCount: 14 } }), /responses differ/);
  const scoredRecall = values("Frances_Recall");
  assert.equal(scoredRecall[1].at(-1), false);
  const legacyRecall = scoredRecall.map((row: unknown[]) => row.slice(0, -1));
  assert.deepEqual(planScoreBackfill(legacyRecall, { title: "Frances_Recall", rows: scoredRecall }, { sheetId: 11, title: "Frances_Recall", gridProperties: { rowCount: 2, columnCount: legacyRecall[0].length } }).expected, scoredRecall);
  for (const name of ["Learning", "Memory", "Recall", "Recognition", "Matching", "Telemetry", "NVLT", "Questionnaire"]) {
    const header = values("Frances_" + name)[0];
    for (const key of ["study_slug", "version_id", "automated_test", "edit_mode_deployment", "nvlt_version"]) assert.ok(!header.includes(key));
  }
  await syncSheets();
  assert.equal(grids.size, 11);
  assert.equal(cells.get("Frances_Recall").length, 2);
  await syncSheets("test");
  await Promise.all([syncSheets("test"), syncSheets("test")]);
  assert.equal(values("Frances_Languages").length, 3);
  assert.equal(cells.get("Frances_Wide").length, 2);
  assert.equal(cells.get("Frances_Participants").length, 2);
  const oldParticipant = cells.get("Frances_Participants");
  const ageColumn = values("Frances_Questionnaire")[0].indexOf("age");
  cells.get("Frances_Questionnaire")[1].values[ageColumn].userEnteredValue.numberValue = 99;
  oldParticipant.push({ values: [{ userEnteredValue: { stringValue: "retain-me" } }] });
  const oldRecall = JSON.stringify(cells.get("Frances_Recall"));
  await syncSheets(undefined, true);
  assert.equal(values("Frances_Questionnaire")[1][ageColumn], 99);
  assert.equal(values("Frances_Participants")[2][0], "retain-me");
  assert.equal(JSON.stringify(cells.get("Frances_Recall")), oldRecall);
  await syncSheets("test", false, true);
  assert.equal(values("Frances_Questionnaire")[1][ageColumn], 99);
  assert.equal(JSON.stringify(cells.get("Frances_Recall")), oldRecall);
  assert.equal(values("Frances_NVLT").length, 2);
  const unchangedMatching = JSON.stringify(cells.get("Frances_Matching"));
  await syncSheets("test", false, false, true);
  assert.equal(JSON.stringify(cells.get("Frances_Matching")), unchangedMatching);
  assert.equal(values("Frances_Telemetry").length, 2);
  oldParticipant.pop();
  mismatch = true;
  await assert.rejects(syncSheets(), /readback mismatch/);
  mismatch = false;
  populated = false;
  conflict = true;
  await assert.rejects(syncSheets(), /headers/);
  assert.equal(cells.get("Frances_Recall").length, 2);
  conflict = false;
  const existingParticipant = cells.get("Frances_Participants")[1].values;
  existingParticipant[2].userEnteredValue.boolValue = false;
  await assert.rejects(syncSheets(), /Spreadsheet rows/);
  assert.equal(cells.get("Frances_Participants").length, 2);
  existingParticipant[2].userEnteredValue.boolValue = true;
  await assert.rejects(syncSheets(), /Spreadsheet rows/);
  assert.equal(lock, null);
  console.log("Sheets tests passed");
}

void test();
