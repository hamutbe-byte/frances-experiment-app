import assert from "node:assert/strict";
import { JWT } from "google-auth-library";
import { GET } from "@/app/api/cron/sheets/route";
import { makeTabs, sessionRequests, syncSheets } from "@/lib/sheets";
import { flushAnswers, queueAnswer } from "@/lib/answer-writes";

async function test() {
  let attempts = 0;
  queueAnswer("test", async () => { if (!attempts++) throw new Error("temporary failure"); });
  await flushAnswers("test");
  await flushAnswers("test");
  assert.equal(attempts, 2);
  const tabs = makeTabs([{ id: "test", questionnaire: { nvlt: { questions: [] } } }],
    [[{ session_id: "test", trial_index: 1 }, { session_id: "test", trial_index: 2 }], [], [], [], [], []]);
  assert.deepEqual(tabs[0].rows[1][tabs[0].rows[0].indexOf("nvlt")], { questions: [] });
  const requests = sessionRequests(tabs[1], {
    sheetId: 2, title: tabs[1].title, gridProperties: { rowCount: 5, columnCount: 20 }
  }, [tabs[1].rows[0], ["other"], tabs[1].rows[1]], "test") as Record<string, any>[];
  assert.equal(requests[1].updateCells.start.rowIndex, 2);
  assert.equal(requests[2].appendCells.rows.length, 1);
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
  global.fetch = async url => {
    const table = new URL(String(url)).pathname.split("/").at(-1);
    const session = { id: "test", device: { automatedTest: true, editModeDeployment: false },
      questionnaire: { firstName: "PRIVATE", age: 27, languageProfiles: [{ language: "עברית" }] } };
    const rows = !populated ? [] : table === "sessions" ? [session] : [{ session_id: "test", text: "=1+1" }];
    return Response.json(rows, { headers: { "content-range": "0-0/" + rows.length } });
  };
  const header = ["session_id", "edit_mode_deployment", "automated_test", "study_slug", "version_id"];
  Object.assign(JWT.prototype, {
    async request({ url, data }: { url: string; data: { requests: Record<string, any>[] } }) {
      if (url.includes("UNFORMATTED_VALUE")) {
        const valueRanges = Array.from(cells.values(), rows => ({
          values: rows.map((row: { values: { userEnteredValue?: object }[] }) =>
            row.values.map(cell => Object.values(cell.userEnteredValue ?? {})[0] ?? ""))
        }));
        if (mismatch) valueRanges[0].values[1][13] = 99;
        return { data: { valueRanges } };
      }
      if (url.includes("values:batchGet")) {
        return { data: { valueRanges: Array.from(grids, () => ({ values: [conflict ? ["other"] : header] })) } };
      }
      if (!data) return { data: { sheets: Array.from(grids.values(), properties => ({ properties })) } };
      for (const { addSheet, updateCells } of data.requests) {
        if (addSheet) {
          assert.ok(!grids.has(addSheet.properties.sheetId));
          grids.set(addSheet.properties.sheetId, addSheet.properties);
        }
        if (updateCells) {
          const grid = grids.get(updateCells.range.sheetId);
          assert.deepEqual(updateCells.range, { sheetId: grid.sheetId });
          cells.set(grid.title, updateCells.rows);
        }
      }
    }
  });
  const result = await GET(new Request(endpoint, { headers: { authorization: "Bearer " + secret } }));
  assert.equal(result.status, 200);
  assert.equal(grids.size, 7);
  assert.ok(!JSON.stringify([...cells.values()]).includes("PRIVATE"));
  const recall = cells.get("Frances_Recall")[1].values;
  assert.equal(recall[1].userEnteredValue.boolValue, false);
  assert.equal(recall[2].userEnteredValue.boolValue, true);
  assert.deepEqual(recall[7].userEnteredValue, { stringValue: "=1+1" });
  await syncSheets();
  assert.equal(grids.size, 7);
  assert.equal(cells.get("Frances_Recall").length, 2);
  mismatch = true;
  await assert.rejects(syncSheets(), /readback mismatch/);
  mismatch = false;
  populated = false;
  conflict = true;
  await assert.rejects(syncSheets(), /headers/);
  assert.equal(cells.get("Frances_Recall").length, 2);
  conflict = false;
  await syncSheets();
  for (const rows of cells.values()) assert.equal(rows.length, 1);
  console.log("Sheets tests passed");
}

void test();
