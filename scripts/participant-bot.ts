import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { chromium, expect, type Browser, type Locator, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

import { getCorsiTrial, getExpectedCorsiResponse } from "@/lib/corsi";
import { getConfiguredNvltLevels } from "@/lib/nvlt";
import { findCountryName } from "@/content/country-options";
import { getStudyOrThrow } from "@/lib/study";
import type { SessionBundle } from "@/lib/types";

function loadEnvFile(filePath: string) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    const equalsIndex = line.indexOf("=");
    if (equalsIndex <= 0) {
      continue;
    }

    const key = line.slice(0, equalsIndex).trim();
    if (!key || process.env[key] !== undefined) {
      continue;
    }

    let value = line.slice(equalsIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }

    process.env[key] = value;
  }
}

loadEnvFile(path.resolve(process.cwd(), ".env.local"));
loadEnvFile(path.resolve(process.cwd(), ".env"));

function resolveBaseUrl(value: string) {
  return value.includes("://") ? new URL(value) : new URL(`https://${value}`);
}

const baseUrl = resolveBaseUrl(process.env.PARTICIPANT_BASE_URL ?? "http://127.0.0.1:3000");
const studySlug = process.env.PARTICIPANT_STUDY_SLUG ?? "frances-2020";
const headless = process.env.PARTICIPANT_HEADLESS !== "false";
const timeoutMs = Number(process.env.PARTICIPANT_TIMEOUT_MS ?? 20_000);
const debug = process.env.PARTICIPANT_DEBUG === "true";
const checkTelemetry = process.env.PARTICIPANT_CHECK_TELEMETRY === "true";
const checkNvlt = process.env.PARTICIPANT_CHECK_NVLT === "true";
const checkResume = process.env.PARTICIPANT_CHECK_RESUME === "true";
const checkNvltGate = process.env.PARTICIPANT_CHECK_NVLT_GATE === "true";
const checkAdminRecovery = process.env.PARTICIPANT_CHECK_ADMIN_RECOVERY === "true";
const recoveryBrowsers: Browser[] = [];
let recoveryCreationRequests = 0;

async function verifyNvltGate(page: Page, id: string, progress: number) {
  const endpoint = appUrl(`/api/session/${id}`);
  const before = await waitForSessionBundle(id, { comprehension: 0, distractor: 0, recall: 0, recognition: 0, matching: 0, status: "created", nvltProgress: progress });
  for (const stage of ["learning", "distractor", "recall", "matching"]) {
    assert.equal((await page.request.post(endpoint, { data: { status: stage } })).status(), 409);
  }
  const attempted = [
    ["comprehension", { trialIndex: 1, answer: "yes", responseTimeMs: 100 }],
    ["distractor", { trialIndex: 1, direction: "forward", sequenceLength: 2, shownSequence: [0, 4], responseSequence: [0, 4], responseTimeMs: 100 }],
    ["recall", { promptIndex: 1, text: "test", firstKeystrokeLatencyMs: 10, totalResponseTimeMs: 100, editCount: 1, pasted: false, pasteCount: 0 }],
    ["recognition", { promptIndex: 1, selectedOptionIndex: 1, responseTimeMs: 100 }],
    ["matching", { trialIndex: 1, answer: "yes", responseTimeMs: 100 }]
  ] as const;
  for (const [phase, data] of attempted) assert.equal((await page.request.post(`${endpoint}/${phase}`, { data })).status(), 409);
  const fake = getConfiguredNvltLevels().flatMap(level => level.questions.map(q => ({ level: level.id, order: q.order, durationMs: 1000, selections: q.prompts.map(() => null) })));
  assert.equal((await page.request.post(`${endpoint}/nvlt?nextQuestionIndex=${fake.length}`, { data: fake })).status(), 409);
  for (const path of ["learn/1", "distractor", "recall/1", "matching"]) {
    await page.goto(appUrl(`/study/${studySlug}/${path}?session=${id}`), { waitUntil: "commit" });
    await page.waitForURL(url => url.pathname === "/nvlt" && url.searchParams.get("session") === id);
  }
  const after = await waitForSessionBundle(id, { comprehension: 0, distractor: 0, recall: 0, recognition: 0, matching: 0, status: "created" });
  assert.deepEqual(after.questionnaire?.nvlt, before.questionnaire?.nvlt);
  assert.equal(after.questionnaire?.nvlt?.nextQuestionIndex ?? 0, progress);
  log(`NVLT gate: at checkpoint ${progress}, direct routes, phase updates, response writes and skipped final NVLT submission were rejected; progress preserved.`);
}

async function recoverInNewBrowser(page: Page, sessionId: string) {
  const before = await waitForSessionBundle(sessionId, { comprehension: 15 });
  const password = process.env.ADMIN_PASSWORD;
  assert.ok(password, "Configure ADMIN_PASSWORD locally before running the recovery test");
  const adminBrowser = await chromium.launch({ headless });
  let recoveryUrl: string;
  try {
    const admin = await adminBrowser.newContext({ httpCredentials: { username: "admin", password } });
    const detail = await admin.newPage();
    const response = await detail.goto(appUrl(`/admin/sessions/${sessionId}`));
    assert.equal(response?.status(), 200, "Admin login failed");
    recoveryUrl = await detail.locator('input[readonly][value*="/api/resume?"]').inputValue();
    assert.equal(new URL(recoveryUrl).searchParams.get("id"), sessionId);
  } finally { await adminBrowser.close(); }
  await page.context().close();
  const browser = await chromium.launch({ headless });
  recoveryBrowsers.push(browser);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "he-IL", timezoneId: "Asia/Jerusalem" });
  await context.route(appUrl("/api/session"), async route => {
    if (route.request().method() === "POST") {
      recoveryCreationRequests++;
      await route.continue({ headers: { ...route.request().headers(), "x-frances-automated-test": "participant-bot" } });
    } else await route.continue();
  });
  participantRequest = context.request;
  const next = await context.newPage();
  next.setDefaultTimeout(timeoutMs);
  assert.equal((await context.request.get(appUrl(`/api/session/${sessionId}`))).status(), 404);
  await next.goto(recoveryUrl, { waitUntil: "domcontentloaded" }).catch(() => { throw new Error("Recovery link navigation failed"); });
  await next.waitForURL(url => url.pathname.endsWith("/learn/16") && url.searchParams.get("session") === sessionId);
  const after = await waitForSessionBundle(sessionId, { comprehension: 15 });
  assert.deepEqual(after.questionnaire, before.questionnaire);
  assert.deepEqual(after.comprehension, before.comprehension);
  assert.deepEqual(after.session.recallPromptOrder, before.session.recallPromptOrder);
  assert.deepEqual(after.session.matchingTrialOrder, before.session.matchingTrialOrder);
  log("Admin-generated recovery link restored lesson 16 in a new browser process; all 15 saved responses unchanged.");
  return next;
}

async function reopen(page: Page, stage: string, id?: string) {
  const context = page.context();
  await page.close();
  const next = await context.newPage();
  next.setDefaultTimeout(timeoutMs);
  await next.goto(appUrl("/"), { waitUntil: "domcontentloaded" });
  if (id) await next.waitForURL(url => url.pathname.includes(stage) && url.searchParams.get("session") === id);
  log(`Reopened ${stage}${id ? " with same session" : ""}`);
  return next;
}
// One-based word positions for the default 1000 and 2000 sections.
const nvltSelections = [
  "543", "123", "512", "246", "426", "543", "531", "314", "623", "241",
  "316", "631", "132", "243", "321", "624", "241", "513", "562", "452"
];

const supabaseUrl = process.env.SUPABASE_URL?.trim() ?? "";
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
const supabase =
  supabaseUrl && supabaseServiceRoleKey
    ? createClient(supabaseUrl, supabaseServiceRoleKey, {
        auth: {
          autoRefreshToken: false,
          detectSessionInUrl: false,
          persistSession: false
        }
      })
    : null;

type BundleExpectation = {
  questionnaire?: boolean;
  comprehension?: number;
  distractor?: number;
  recall?: number;
  recognition?: number;
  matching?: number;
  status?: SessionBundle["session"]["status"];
  nvltProgress?: number;
};

function log(message: string) {
  process.stdout.write(`${message}\n`);
}

function appUrl(pathname: string) {
  return new URL(pathname, baseUrl).toString();
}

let participantRequest: Page["request"];
async function fetchJson<T>(pathname: string): Promise<T> {
  if (pathname.startsWith("/api/session/")) {
    const response = await participantRequest.get(appUrl(pathname));
    try {
      assert.equal(response.status(), 200, "Owner session read");
      return await response.json() as T;
    } finally {
      await response.dispose();
    }
  }
  const response = await fetch(appUrl(pathname), { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`${pathname} failed with ${response.status}: ${await response.text()}`);
  }

  return (await response.json()) as T;
}

async function fetchText(pathname: string): Promise<string> {
  const response = await fetch(appUrl(pathname), { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`${pathname} failed with ${response.status}: ${await response.text()}`);
  }

  return await response.text();
}

async function waitForSessionBundle(sessionId: string, expectation: BundleExpectation, waitTimeoutMs = timeoutMs) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < waitTimeoutMs) {
    const bundle = await fetchJson<SessionBundle>(`/api/session/${sessionId}`);
    if (expectation.nvltProgress !== undefined && (bundle.questionnaire?.nvlt?.nextQuestionIndex ?? 0) !== expectation.nvltProgress) {
      await new Promise(resolve => setTimeout(resolve, 250));
      continue;
    }

    if (expectation.questionnaire && !bundle.questionnaire) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      continue;
    }

    if (expectation.comprehension !== undefined && bundle.comprehension.length !== expectation.comprehension) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      continue;
    }

    if (expectation.distractor !== undefined && bundle.distractor.length !== expectation.distractor) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      continue;
    }

    if (expectation.recall !== undefined && bundle.recall.length !== expectation.recall) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      continue;
    }

    if (expectation.recognition !== undefined && bundle.recognition.length !== expectation.recognition) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      continue;
    }

    if (expectation.matching !== undefined && bundle.matching.length !== expectation.matching) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      continue;
    }

    if (expectation.status !== undefined && bundle.session.status !== expectation.status) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      continue;
    }

    return bundle;
  }

  throw new Error(`Timed out waiting for session ${sessionId} to satisfy ${JSON.stringify(expectation)}.`);
}

function languageProfiles(page: Page) {
  return page.locator("section.form-section:has(.questionnaire-language-header)");
}

async function fillMatrixSection(section: Locator, rows: Array<{ value: string; select: string }>) {
  const languageRow = section.locator("table tbody tr").nth(0);
  const selectionRow = section.locator("table tbody tr").nth(1);

  for (let index = 0; index < rows.length; index += 1) {
    await languageRow.locator("td").nth(index).locator("select").selectOption(rows[index].value);
    await selectionRow.locator("td").nth(index).locator("select").selectOption(rows[index].select);
  }
}

async function fillQuestionnaire(page: Page) {
  const personal = page.locator("section.form-section").first();
  await personal.locator('input[type="text"]').first().fill("נועה");
  await personal.locator('input[type="text"]').nth(1).fill("כהן");
  await expect(personal.locator('input[type="email"]')).toHaveCount(0);
  await personal.locator('input[type="number"]').fill("29");
  await personal.locator('input[name="gender"]').nth(1).check();
  if (checkResume) {
    page = await reopen(page, "questionnaire");
    await expect(page.locator('section.form-section').first().locator('input[type="text"]').first()).toHaveValue("נועה");
  }

  const sections = page.locator("section.form-section");

  const dominanceSection = sections.nth(1);
  await dominanceSection.locator("select").nth(0).selectOption("עברית");
  await dominanceSection.locator("select").nth(1).selectOption("אנגלית");

  const acquisitionSection = sections.nth(2);
  await acquisitionSection.locator("select").nth(0).selectOption("עברית");
  await acquisitionSection.locator("select").nth(1).selectOption("אנגלית");

  const exposureSection = sections.nth(3);
  await fillMatrixSection(exposureSection, [
    { value: "עברית", select: "70" },
    { value: "אנגלית", select: "30" }
  ]);

  const readingSection = sections.nth(4);
  await fillMatrixSection(readingSection, [
    { value: "אנגלית", select: "60" },
    { value: "עברית", select: "40" }
  ]);

  const speakingSection = sections.nth(5);
  await fillMatrixSection(speakingSection, [
    { value: "עברית", select: "80" },
    { value: "אנגלית", select: "20" }
  ]);

  await fillMatrixSection(sections.nth(6), [
    { value: "עברית", select: "60" },
    { value: "אנגלית", select: "40" }
  ]);
  await fillMatrixSection(sections.nth(7), [
    { value: "עברית", select: "50" },
    { value: "אנגלית", select: "50" }
  ]);

  const education = sections.filter({ has: page.locator('input[name="english-course-level"]') });
  await education.locator('input[type="number"]').fill("16");
  await education.locator('input[name="english-course-level"][value="advanced_b"]').check();
  await education.locator('input[name="academic-english-placement"][value="pre_basic_a"]').check();
  await sections.nth(8).locator('input[type="search"]').fill(findCountryName("US")!);
  await sections.nth(9).locator('input[type="number"]').fill("12");
  await sections.nth(10).locator('input[type="search"]').fill(findCountryName("GB")!);
  await sections.nth(10).locator('input[type="number"]').fill("2");
  await sections.locator('input[type="checkbox"]').last().check();

  const profiles = languageProfiles(page);
  await profiles.first().locator("select").first().selectOption("ערבית");
  for (const [index, values] of [[12, 12, 10, 12], [6, 7, 2, 4, 5]].entries()) {
    const profile = profiles.nth(index);
    const numbers = profile.locator('input[type="number"]');
    await expect(numbers).toHaveCount(values.length);
    for (const [i, value] of values.entries()) {
      await numbers.nth(i).fill(String(value));
    }
    const ratings = profile.locator("select").filter({ has: page.locator('option[value="8"]') });
    await expect(ratings).toHaveCount(15);
    for (const rating of await ratings.all()) await rating.selectOption("8");
  }

  await page.locator(".actions button").last().click();
  return page;
}

async function completeLearning(page: Page, sessionId: string) {
  const study = getStudyOrThrow(studySlug);
  const bundle = await waitForSessionBundle(sessionId, { questionnaire: true });
  const version = study.versions.find((entry) => entry.id === bundle.session.versionId);
  assert.ok(version, `Unknown study version ${bundle.session.versionId}.`);

  if (checkTelemetry) {
    await expect(page.locator(".answer-grid .answer-button").first()).toBeVisible({ timeout: timeoutMs });
    const resize = page.waitForResponse(response =>
      response.url().endsWith("/" + sessionId + "/telemetry") &&
      response.request().postDataJSON()?.eventType === "resize", { timeout: timeoutMs });
    await page.setViewportSize({ width: 1400, height: 900 });
    assert.ok((await resize).ok(), "Resize telemetry request failed");
    await page.evaluate(() => {
      window.dispatchEvent(new Event("blur"));
      // Headless Chromium does not reliably background a second tab.
      try {
        for (const value of ["hidden", "visible"]) {
          Object.defineProperty(document, "visibilityState", { configurable: true, value });
          document.dispatchEvent(new Event("visibilitychange"));
        }
      } finally {
        Reflect.deleteProperty(document, "visibilityState");
      }
      window.dispatchEvent(new Event("focus"));
    });
    log("Resize saved; simulated focus loss and regain.");
  }

  for (const trial of version.learningTrials) {
    const answerButtons = page.locator(".answer-grid .answer-button");
    await answerButtons.filter({ has: page.getByText(trial.correctAnswer === "yes" ? "Yes" : "No", { exact: true }) }).click();

    if (trial.trialIndex < version.learningTrials.length) {
    await page.waitForURL((url) => url.pathname.includes(`/learn/${trial.trialIndex + 1}`), {
      timeout: timeoutMs,
      waitUntil: "commit"
    });
    } else {
      await page.waitForURL((url) => url.pathname.includes("/distractor"), {
        timeout: timeoutMs,
        waitUntil: "commit"
      });
    }
    if (checkResume && trial.trialIndex === 2) page = await reopen(page, "/learn/3", sessionId);
    if (checkAdminRecovery && trial.trialIndex === 15) page = await recoverInNewBrowser(page, sessionId);
  }

  await waitForSessionBundle(sessionId, { comprehension: version.learningTrials.length, status: "distractor" });
  if (baseUrl.protocol === "https:") {
    const late = await page.request.post(appUrl("/api/session/" + sessionId), { data: { status: "learning" } });
    assert.equal(late.status(), 200);
    assert.equal((await late.json()).session.status, "distractor");
    log("Late learning update did not regress the session.");
  }
  return page;
}

async function completeDistractor(page: Page, sessionId: string) {
  for (let trialIndex = 1; trialIndex <= 20; trialIndex += 1) {
    const startButton = page.locator(".corsi-actions button").first();
    const trial = getCorsiTrial(sessionId, trialIndex);
    const expectedSequence = getExpectedCorsiResponse(trial.direction, trial.sequence);

    await expect(startButton).toBeEnabled({ timeout: timeoutMs });
    await startButton.click();
    await expect(page.locator(".corsi-block").first()).toBeEnabled({ timeout: timeoutMs });

    for (const blockIndex of expectedSequence) {
      await page.locator(".corsi-block").nth(blockIndex).click();
    }

    if (trialIndex < 20) {
      await expect(startButton).toBeEnabled({ timeout: timeoutMs });
      if (checkResume && trialIndex === 2) page = await reopen(page, "/distractor", sessionId);
    } else {
      await waitForSessionBundle(sessionId, { distractor: 20 });
      await page.evaluate((sessionIdValue) => {
        window.localStorage.setItem(`frances-distractor-ends-at:${sessionIdValue}`, String(Date.now() - 1000));
      }, sessionId);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForURL((url) => url.pathname.includes("/recall/1"), {
        timeout: timeoutMs,
        waitUntil: "commit"
      });
    }
  }

  await waitForSessionBundle(sessionId, { distractor: 20, status: "recall" });
  return page;
}

async function completeRecall(page: Page, sessionId: string) {
  const study = getStudyOrThrow(studySlug);
  const bundle = await waitForSessionBundle(sessionId, { distractor: 20 });
  const promptOrder = bundle.session.recallPromptOrder.length > 0 ? bundle.session.recallPromptOrder : study.recallPrompts.map((entry) => entry.promptIndex);

  for (let position = 1; position <= promptOrder.length; position += 1) {
    const promptIndex = promptOrder[position - 1];
    const prompt = study.recallPrompts.find((entry) => entry.promptIndex === promptIndex);
    assert.ok(prompt, `Missing recall prompt ${promptIndex}.`);

    await expect(page.locator("#recall-answer")).toBeVisible({ timeout: timeoutMs });
    if (checkTelemetry && position === 1) {
      // Exercise the handlers without reading or replacing the system clipboard.
      await page.locator("#recall-answer").dispatchEvent("copy");
      await page.locator("#recall-answer").dispatchEvent("paste");
    }
    await page.locator("#recall-answer").fill(prompt.pseudoword);
    await page.locator(".question-block .actions button").click();
    if (checkResume && position === 2) page = await reopen(page, "/recall/2", sessionId);

    await expect(page.locator(".option-button").first()).toBeVisible({ timeout: timeoutMs });
    const correctOptionPosition = prompt.recognitionOptions.findIndex((option) => option.isCorrect);
    assert.ok(correctOptionPosition >= 0, `Missing correct recognition option for prompt ${promptIndex}.`);
    await page.locator(".option-button").nth(correctOptionPosition).click();

    if (position < promptOrder.length) {
      await page.waitForURL((url) => url.pathname.includes(`/recall/${position + 1}`), {
        timeout: timeoutMs,
        waitUntil: "commit"
      });
    } else {
      await page.waitForURL((url) => url.pathname.includes("/matching"), {
        timeout: timeoutMs,
        waitUntil: "commit"
      });
    }
    if (checkResume && position === 3) page = await reopen(page, "/recall/4", sessionId);
  }

  await waitForSessionBundle(sessionId, { recall: promptOrder.length, recognition: promptOrder.length, status: "matching" });
  return page;
}

async function completeMatching(page: Page, sessionId: string) {
  const study = getStudyOrThrow(studySlug);
  const bundle = await waitForSessionBundle(sessionId, { recall: 8, recognition: 8 });
  const order = bundle.session.matchingTrialOrder.length > 0 ? bundle.session.matchingTrialOrder : study.matchingTrials.map((entry) => entry.trialIndex);
  for (let position = 0; position < order.length; position += 1) {
    const answerButtons = page.locator(".matching-panel .answer-button");
    const trialIndex = order[position];
    const trial = study.matchingTrials.find((entry) => entry.trialIndex === trialIndex);
    assert.ok(trial, `Missing matching trial ${trialIndex}.`);

    await answerButtons.nth(trial.correctAnswer === "yes" ? 0 : 1).click();
    await waitForSessionBundle(sessionId, { matching: position + 1 });
    if (checkResume && position === 2) page = await reopen(page, "/matching", sessionId);
  }

  await waitForSessionBundle(sessionId, { matching: order.length, status: "complete" });
  await expect(page.locator(".screen-panel")).toContainText(/סיום|בוצע|הושלם/).catch(() => null);
  return page;
}

async function verifyDatabase(sessionId: string) {
  if (!supabase) {
    log("Skipping direct Supabase verification because SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not set.");
    return;
  }

  const { data: sessionRow, error: sessionError } = await supabase.from("sessions").select("*").eq("id", sessionId).single();
  if (sessionError) {
    throw sessionError;
  }

  assert.ok(sessionRow.questionnaire, "Expected questionnaire to be stored in public.sessions.questionnaire.");
  assert.equal(sessionRow.questionnaire.countryOfBirth, findCountryName("US"));
  assert.equal(sessionRow.questionnaire.immigrationCountry, findCountryName("GB"));
  assert.equal(sessionRow.questionnaire.ageAtImmigration, 12);
  assert.equal(sessionRow.questionnaire.immigrationYears, 2);
  assert.equal(sessionRow.questionnaire.hasAttentionDisorder, true);
  assert.equal(sessionRow.questionnaire.languageProfiles.length, 2);
  assert.equal(sessionRow.questionnaire.languageProfiles[0].language, "ערבית");
  assert.equal(sessionRow.questionnaire.languageProfiles[1].language, "אנגלית");
  assert.equal(sessionRow.questionnaire.englishCourseLevel, "advanced_b");
  assert.equal(sessionRow.questionnaire.academicEnglishPlacement, "pre_basic_a");
  if (checkNvlt) {
    assert.ok(sessionRow.questionnaire.consentAcceptedAt);
    assert.ok(sessionRow.questionnaire.questionnaireDurationMs > 0);
    const questions = sessionRow.questionnaire.nvlt.questions;
    assert.equal(questions.length, nvltSelections.length);
    nvltSelections.forEach((selections, i) => {
      assert.equal(questions[i].selections.join(""), selections);
      assert.ok(questions[i].durationMs > 0);
    });
    const mirrored = await supabase.from("nvlt_responses").select("*").eq("session_id", sessionId).order("level").order("question_order");
    if (mirrored.error) throw mirrored.error;
    assert.equal(mirrored.data.length, questions.length);
    for (const [i, row] of mirrored.data.entries()) {
      const question = questions[i];
      assert.equal(row.level, question.level);
      assert.equal(row.question_order, question.order);
      assert.deepEqual(row.selections, question.selections);
      assert.deepEqual([row.selection_1, row.selection_2, row.selection_3], question.selections);
      assert.equal(row.duration_ms, question.durationMs);
      assert.equal(row.nvlt_completed, true);
    }
    log("Verified consent, questionnaire timing and all 60 NVLT selections.");
  }
  assert.equal(sessionRow.device?.automatedTest, true, "Expected the session to be marked as a bot run.");

  assert.equal(sessionRow.status, "complete");
  const study = getStudyOrThrow(studySlug);
  const version = study.versions.find((item) => item.id === sessionRow.version_id);
  assert.ok(version);
  const phases = [
    ["comprehension", version.learningTrials.length],
    ["distractor", 20],
    ["recall", study.recallPrompts.length],
    ["recognition", study.recallPrompts.length],
    ["matching", study.matchingTrials.length]
  ] as const;
  for (const [phase, count] of phases) {
    const { data, error }: { data: Record<string, unknown>[] | null; error: unknown } =
      await supabase.from(phase + "_responses").select("*").eq("session_id", sessionId);
    if (error) throw error;
    assert.ok(data, phase + " read failed");
    assert.equal(data.length, count, phase + " response count");
    data.forEach((row: Record<string, unknown>) => {
      assert.ok(Number.isFinite(row.response_time_ms ?? row.total_response_time_ms), phase + " response time");
      assert.ok(row.answered_at ?? row.submitted_at, phase + " timestamp");
      if (phase === "recall") {
        const prompt = study.recallPrompts.find((p) => p.promptIndex === row.prompt_index);
        assert.ok(prompt);
        assert.equal(row.text, prompt.pseudoword);
      } else {
        assert.equal(row.correct, true, phase + " answer " + (row.trial_index ?? row.prompt_index));
      }
    });
    log(phase + ": verified " + count + " responses in Supabase.");
  }
  const telemetry = await supabase.from("telemetry_events").select("stage,event_type,created_at").eq("session_id", sessionId);
  if (telemetry.error) throw telemetry.error;
  log("Telemetry events: " + telemetry.data.length);
  if (checkTelemetry) {
    const events = new Set(telemetry.data.filter(row => row.created_at).map(row => row.stage + ":" + row.event_type));
    for (const event of [
      "learning:resize", "learning:focus_lost", "learning:focus_gained",
      "learning:visibility_hidden", "learning:visibility_visible", "recall:copy", "recall:paste"
    ]) {
      assert.ok(events.has(event), "Missing telemetry: " + event);
    }
    log("Verified: " + [...events].join(", "));
  }
}

async function verifyExtraction(sessionId: string) {
  if (!["localhost", "127.0.0.1", "[::1]"].includes(baseUrl.hostname)) {
    for (const format of ["json", "csv"]) {
      const response = await fetch(appUrl("/admin/export?format=" + format), { method: "HEAD" });
      assert.equal(response.status, 401, "Hosted exports must require authentication");
    }
    log("Anonymous access to hosted exports blocked.");
    return;
  }
  const json = await fetchJson<{ sessions: Array<{ session: { id: string } }> }>("/admin/export?format=json");
  assert.ok(json.sessions.some((entry) => entry.session.id === sessionId), "Expected admin export JSON to include the participant session.");

  const csv = await fetchText("/admin/export?format=csv&type=responses");
  assert.match(csv, new RegExp(sessionId));
}

async function main() {
  if (checkAdminRecovery) {
    assert.ok(process.env.ADMIN_PASSWORD, "Set ADMIN_PASSWORD in the local environment (do not share it in chat)");
    assert.ok(supabase, "Supabase configuration is required for admin recovery verification");
  }
  const verifyId = process.env.PARTICIPANT_VERIFY_SESSION_ID;
  if (verifyId) {
    assert.ok(supabase, "Supabase settings are required for verification.");
    await verifyDatabase(verifyId);
    return;
  }
  const browser = await chromium.launch({ headless });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "he-IL",
    timezoneId: "Asia/Jerusalem"
  });
  await context.route(appUrl("/api/session"), async (route) => {
    const request = route.request();
    if (request.method() !== "POST") {
      await route.continue();
      return;
    }
    const headers: Record<string, string> = { ...request.headers(), "x-frances-automated-test": "participant-bot" };
    if (checkResume && headers["x-frances-creation-key"]) {
      const first = await route.fetch({ headers });
      const retry = await route.fetch({ headers });
      assert.ok(first.ok() && retry.ok());
      assert.equal((await first.json()).session.id, (await retry.json()).session.id);
      log("Repeated questionnaire submission returned the same session.");
      await route.fulfill({ response: retry });
    } else await route.continue({ headers });
  });
  let page = await context.newPage();
  participantRequest = context.request;
  page.setDefaultTimeout(timeoutMs);

  if (debug) {
    page.on("request", (request) => {
      if (request.url().includes("/api/session")) {
        log(`request ${request.method()} ${request.url()}`);
      }
    });
    page.on("response", async (response) => {
      if (response.url().includes("/api/session")) {
        log(`response ${response.status()} ${response.url()}`);
      }
    });
  }

  try {
    const startUrl = appUrl(checkNvltGate ? `/study/${studySlug}/start?next=${encodeURIComponent(`/study/${studySlug}/learn/1`)}` : checkNvlt ? "/" : `/study/${studySlug}/start`);
    log(`Opening participant flow at ${startUrl}`);
    await page.goto(startUrl, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle");
    const consentButton = page.locator(".consent-actions button");
    await expect(consentButton.or(languageProfiles(page).first())).toBeVisible({ timeout: timeoutMs });
    if (await consentButton.isVisible()) {
      await consentButton.click();
    }
    await expect(languageProfiles(page).first()).toBeVisible({ timeout: timeoutMs });

    page = await fillQuestionnaire(page);
    if (checkNvlt) {
      await page.waitForURL(url => url.pathname === "/nvlt" && url.searchParams.has("session"));
      log(`Bot session id: ${new URL(page.url()).searchParams.get("session")}`);
      if (checkNvltGate) {
        const id = new URL(page.url()).searchParams.get("session")!;
        log(`NVLT-gate session id: ${id}`);
        await verifyNvltGate(page, id, 0);
      }
      await page.locator(".nvlt-example-actions button").click();
      for (const [index, selections] of nvltSelections.entries()) {
        const inputs = page.locator("input.nvlt-number-input");
        for (const [i, value] of [...selections].entries()) await inputs.nth(i).fill(value);
        await page.locator(".nvlt-bottom-controls button").last().click();
        if (checkNvltGate && index === 1) {
          const id = new URL(page.url()).searchParams.get("session")!;
          await expect(page.locator(".nvlt-page-title")).toContainText("3");
          await verifyNvltGate(page, id, 2);
          await expect(page.locator(".nvlt-page-title")).toContainText("3");
        }
        if (checkResume && index === 1) {
          const id = new URL(page.url()).searchParams.get("session");
          assert.ok(id);
          await expect(page.locator(".nvlt-page-title")).toContainText("3");
          page = await reopen(page, "/nvlt", id);
          await expect(page.locator(".nvlt-page-title")).toContainText("3");
        }
      }
      log("Submitted default NVLT sections.");
    }
    if (debug) {
      await page.waitForTimeout(1500);
      log(`Post-submit URL: ${page.url()}`);
      log(`Post-submit body:\n${await page.locator("body").innerText()}`);
    }
    await page.waitForURL((url) => url.pathname.includes("/learn/1") && url.searchParams.has("session"), {
      timeout: timeoutMs,
      waitUntil: "commit"
    });

    const sessionId = new URL(page.url()).searchParams.get("session");
    assert.ok(sessionId, "Expected the questionnaire submission to create a session id.");
    log(`Session id: ${sessionId}`);
    if (baseUrl.protocol === "https:") {
      const url = appUrl("/api/session/" + sessionId);
      assert.equal((await fetch(url)).status, 404);
      assert.equal((await fetch(url, { method: "POST", body: "{}" })).status, 404);
      log("Cookie-free reads and writes rejected.");
    }

    const bundleAfterQuestionnaire = await waitForSessionBundle(sessionId, { questionnaire: true });
    assert.equal(bundleAfterQuestionnaire.questionnaire?.firstName, "נועה");
    assert.equal(bundleAfterQuestionnaire.questionnaire?.lastName, "כהן");

    page = await completeLearning(page, sessionId);
    page = await completeDistractor(page, sessionId);
    page = await completeRecall(page, sessionId);
    page = await completeMatching(page, sessionId);

    const finalBundle = await waitForSessionBundle(sessionId, {
      questionnaire: true,
      comprehension: 30,
      distractor: 20,
      recall: 8,
      recognition: 8,
      matching: 32,
      status: "complete"
    });
    assert.equal(finalBundle.session.status, "complete");
    if (checkAdminRecovery) {
      assert.equal(recoveryCreationRequests, 0, "Recovery attempted to create a new session");
      log("No new session creation requests after admin recovery.");
    }

    await verifyDatabase(sessionId);
    await verifyExtraction(sessionId);

    log("Participant bot completed successfully.");
  } finally {
    for (const recovered of recoveryBrowsers) await recovered.close();
    await context.close();
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
