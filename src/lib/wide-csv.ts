import { escapeCsv } from "@/lib/csv";
import { corsiTrialList } from "@/lib/corsi";
import { getConfiguredNvltLevels, getConfiguredNvltLevelIds } from "@/lib/nvlt";
import { getStudyOrThrow } from "@/lib/study";
import { displayCountryName } from "@/content/country-options";
import type { ClientEvent, ParticipantLanguageProfileInput, ParticipantQuestionnaire, SessionBundle } from "@/lib/types";

type Cell = string | number | boolean | null | undefined;
type Row = Map<string, Cell>;
const snake = (key: string) => key.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`);
const slot = (index: number) => String(index).padStart(2, "0");
const range = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

const questionnaireFields = [
  "firstName", "lastName", "todayDate", "consentAcceptedAt", "questionnaireDurationMs", "submittedAt", "age", "dateOfBirth", "gender",
  "yearsOfEducation", "academicEnglishPlacement", "englishCourseLevel", "countryOfBirth", "ageAtImmigration", "immigrationCountry",
  "immigrationYears", "educationLevel", "educationLevelOther", "usaImmigrationDate", "otherImmigrationDetails",
  "hasVisionProblem", "hasHearingImpairment", "hasLanguageDisability", "hasLearningDisability", "hasAttentionDisorder", "disabilityExplanation"
] as const satisfies readonly (keyof ParticipantQuestionnaire)[];
const percentageFields = ["currentExposure", "readingPreference", "speakingPreference", "writingPreference", "listeningPreference"] as const;
const rankFields = ["languagesByDominance", "languagesByAcquisition"] as const;
const profileFields = [
  "language", "languageStatus", "motherTongueExposureAge", "ageBeganAcquiring", "ageBecameFluent", "ageBeganReading", "ageBecameFluentReading",
  "countryYears", "countryMonths", "familyYears", "familyMonths", "schoolWorkYears", "schoolWorkMonths",
  "speakingProficiency", "understandingSpokenLanguageProficiency", "readingProficiency", "learningByFriends", "learningByFamily",
  "learningByReading", "learningByLanguageTapesSelfInstruction", "learningByWatchingTv", "learningByListeningToRadio",
  "exposureToFriends", "exposureToFamily", "exposureToWatchingTv", "exposureToRadioMusic", "exposureToReading",
  "exposureToLanguageLabSelfInstruction", "foreignAccent", "nonNativeIdentificationByAccent"
] as const satisfies readonly (keyof ParticipantLanguageProfileInput)[];
const stages = ["created", "instructions", "learning", "distractor", "recall", "matching", "complete"] as const;
const eventTypes = ["focus_lost", "focus_gained", "visibility_hidden", "visibility_visible", "paste", "copy", "cut", "clipboard_shortcut", "beforeinput_paste", "resize", "navigation_attempt"] as const satisfies readonly ClientEvent["eventType"][];

// These fields are no longer collected by the current questionnaire. Keep
// them in historical exports whenever an actual answer exists.
export function isInactiveWideColumn(key: string): boolean {
  const nvltLevel = /^nvlt_(1000|2000|3000|4000|5000)_\d+_(?:duration_seconds|selection_\d+)$/.exec(key)?.[1];
  if (nvltLevel) return !getConfiguredNvltLevelIds().some(level => level === nvltLevel);
  return /^questionnaire_(?:date_of_birth|education_level|education_level_other|usa_immigration_date|other_immigration_details)$/.test(key)
    || /^questionnaire_culture_\d+_/.test(key)
    || /^questionnaire_language_\d+_(?:language_status|country_months|family_months|school_work_months|foreign_accent|non_native_identification_by_accent)$/.test(key)
    || /^questionnaire_language_01_(?:age_began_acquiring|age_became_fluent|age_began_reading|age_became_fluent_reading)$/.test(key)
    || /^questionnaire_language_(?!01_)\d+_mother_tongue_exposure_age$/.test(key);
}

function fields<T>(row: Row, prefix: string, data: T | null | undefined, keys: readonly (keyof T)[]) {
  for (const key of keys) {
    const raw = data?.[key];
    const value = prefix === "questionnaire" && (key === "countryOfBirth" || key === "immigrationCountry") && typeof raw === "string" ? displayCountryName(raw)
      : prefix === "questionnaire" && typeof raw === "boolean" ? raw ? "yes" : "no" : raw;
    const name = snake(String(key));
    row.set(`${prefix}_${name.replace(/_ms$/, "_seconds")}`, typeof value === "object" ? undefined : name.endsWith("_ms") && typeof value === "number" ? value / 1000 : value as Cell);
  }
}

function maxLength<T>(bundles: SessionBundle[], minimum: number, selector: (b: SessionBundle) => readonly T[] | undefined) {
  return bundles.reduce((max, bundle) => Math.max(max, selector(bundle)?.length ?? 0), minimum);
}

function indexes(expected: number[], actual: number[]) {
  return [...new Set([...expected, ...actual])].sort((a, b) => a - b);
}

export function bundlesToWideRows(bundles: SessionBundle[]): Cell[][] {
  const study = getStudyOrThrow("frances-2020");
  const learnIds = indexes(study.versions.flatMap(v => v.learningTrials.map(t => t.trialIndex)), bundles.flatMap(b => b.comprehension.map(r => r.trialIndex)));
  const recallIds = indexes(study.recallPrompts.map(p => p.promptIndex), bundles.flatMap(b => [...b.recall, ...b.recognition].map(r => r.promptIndex)));
  const matchingIds = indexes(study.matchingTrials.map(t => t.trialIndex), bundles.flatMap(b => b.matching.map(r => r.trialIndex)));
  const distractorIds = indexes(range(corsiTrialList.length), bundles.flatMap(b => b.distractor.map(r => r.trialIndex)));
  const span = bundles.reduce((max, b) => b.distractor.reduce((n, r) => Math.max(n, r.shownSequence.length, r.responseSequence.length), max), Math.max(...corsiTrialList.map(t => t.sequence.length)));
  const nvltItems = new Map<string, number>();
  for (const level of getConfiguredNvltLevels()) for (const q of level.questions) nvltItems.set(`${level.id}_${slot(q.order)}`, q.prompts.length);
  for (const b of bundles) for (const q of b.questionnaire?.nvlt?.questions ?? []) {
    const key = `${q.level}_${slot(q.order)}`;
    nvltItems.set(key, Math.max(nvltItems.get(key) ?? 0, q.selections.length));
  }
  const eventCount = maxLength(bundles, 0, b => b.telemetry);
  const payloadKeys = [...new Set(bundles.flatMap(b => b.telemetry.flatMap(e => Object.keys(e.payload))))].sort();
  const rankedCount = Math.max(...rankFields.map(key => maxLength(bundles, 5, b => b.questionnaire?.[key])));
  const percentageCount = Math.max(...percentageFields.map(key => maxLength(bundles, 5, b => b.questionnaire?.[key])));
  const profileCount = maxLength(bundles, 4, b => b.questionnaire?.languageProfiles);
  const cultureCount = maxLength(bundles, 0, b => b.questionnaire?.cultures);

  function makeRow(bundle?: SessionBundle): Row {
    const row: Row = new Map();
    const session = bundle?.session;
    const q = bundle?.questionnaire;
    row.set("session_id", session?.id);
    fields(row, "session", session, ["versionId", "versionNumber", "status", "createdAt", "updatedAt", "completedAt", "completionCode"]);
    fields(row, "device", session?.device, ["editModeDeployment", "automatedTest", "userAgent", "viewportWidth", "viewportHeight", "language", "platform", "deviceType", "timezone"]);
    fields(row, "questionnaire", q, questionnaireFields);
    for (const key of rankFields) for (const i of range(rankedCount)) row.set(`questionnaire_${snake(key)}_${slot(i)}`, q?.[key]?.[i - 1]);
    for (const key of percentageFields) for (const i of range(percentageCount)) fields(row, `questionnaire_${snake(key)}_${slot(i)}`, q?.[key]?.[i - 1], ["language", "percentage"]);
    for (const i of range(cultureCount)) fields(row, `questionnaire_culture_${slot(i)}`, q?.cultures?.[i - 1], ["culture", "identificationLevel"]);
    for (const i of range(profileCount)) fields(row, `questionnaire_language_${slot(i)}`, q?.languageProfiles?.[i - 1], profileFields);
    fields(row, "nvlt", q?.nvlt, ["version", "submittedAt", "nextQuestionIndex", "followUp"]);
    const savedNvlt = new Map(q?.nvlt?.questions.map(item => [`${item.level}_${slot(item.order)}`, item]));
    for (const [key, count] of nvltItems) {
      const item = savedNvlt.get(key);
      row.set(`nvlt_${key}_duration_seconds`, item ? item.durationMs / 1000 : undefined);
      for (const i of range(count)) row.set(`nvlt_${key}_selection_${slot(i)}`, item?.selections[i - 1]);
    }
    const learning = new Map(bundle?.comprehension.map(r => [r.trialIndex, r]));
    const distractor = new Map(bundle?.distractor.map(r => [r.trialIndex, r]));
    const recall = new Map(bundle?.recall.map(r => [r.promptIndex, r]));
    const recognition = new Map(bundle?.recognition.map(r => [r.promptIndex, r]));
    const matching = new Map(bundle?.matching.map(r => [r.trialIndex, r]));
    for (const i of learnIds) fields(row, `learn_${slot(i)}`, learning.get(i), ["answer", "correct", "responseTimeMs", "answeredAt"]);
    for (const i of distractorIds) {
      const r = distractor.get(i);
      const prefix = `distractor_${slot(i)}`;
      fields(row, prefix, r, ["direction", "sequenceLength", "correct", "responseTimeMs", "answeredAt"]);
      for (const j of range(span)) {
        row.set(`${prefix}_shown_${slot(j)}`, r?.shownSequence[j - 1]);
        row.set(`${prefix}_response_${slot(j)}`, r?.responseSequence[j - 1]);
      }
    }
    const presentation = (order: number[] | undefined, id: number) => { const index = order?.indexOf(id) ?? -1; return index < 0 ? undefined : index + 1; };
    for (const i of recallIds) {
      row.set(`recall_${slot(i)}_presentation_position`, presentation(session?.recallPromptOrder, i));
      fields(row, `recall_${slot(i)}`, recall.get(i), ["pseudoword", "text", "firstKeystrokeLatencyMs", "totalResponseTimeMs", "editCount", "isEmpty", "pasted", "pasteCount", "submittedAt"]);
      fields(row, `recognition_${slot(i)}`, recognition.get(i), ["pseudoword", "selectedOptionIndex", "selectedOptionText", "correct", "responseTimeMs", "answeredAt"]);
    }
    for (const i of matchingIds) {
      row.set(`matching_${slot(i)}_presentation_position`, presentation(session?.matchingTrialOrder, i));
      fields(row, `matching_${slot(i)}`, matching.get(i), ["pictureId", "condition", "answer", "correct", "responseTimeMs", "answeredAt"]);
    }
    const events = [...(bundle?.telemetry ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    row.set("telemetry_count", events.length);
    for (const stage of stages) for (const type of eventTypes) row.set(`telemetry_${stage}_${type}_count`, events.filter(e => e.stage === stage && e.eventType === type).length);
    for (const i of range(eventCount)) {
      const event = events[i - 1];
      const prefix = `telemetry_event_${slot(i)}`;
      fields(row, prefix, event, ["stage", "eventType", "createdAt"]);
      for (const key of payloadKeys) row.set(`${prefix}_payload_${encodeURIComponent(key)}`, event?.payload[key]);
    }
    return row;
  }

  const rows = bundles.map(makeRow);
  const columns = [...makeRow().keys()].filter(key => !isInactiveWideColumn(key) || rows.some(row => {
    const value = row.get(key);
    return value != null && value !== "";
  }));
  return [columns, ...rows.map(row => columns.map(key => row.get(key)))];
}

export function bundlesToWideCsv(bundles: SessionBundle[]) {
  return bundlesToWideRows(bundles).map(row => row.map(escapeCsv).join(",")).join("\n");
}
