"use client";

import type {
  ClientEvent,
  CreateSessionResult,
  DeviceSnapshot,
  DistractorDirection,
  MatchingAnswer,
  ParticipantQuestionnaireInput,
  RecallItemResponse,
  SessionBundle,
  SessionStage,
  YesNoAnswer
} from "@/lib/types";
import { appendQueryParams, buildStudyPath, buildStudyPathWithSession } from "@/lib/study-paths";

export { appendQueryParams, buildStudyPath, buildStudyPathWithSession };

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const payload = await response.text();
    throw new Error(payload || `Request failed with status ${response.status}`);
  }
  return (await response.json()) as T;
}

const sessionBundleCachePrefix = "frances-session-bundle";
const sessionResumeEnabled = process.env.NEXT_PUBLIC_ENABLE_SESSION_RESUME?.trim() !== "false";

function getBundleCacheKey(studySlug: string, sessionId: string) {
  return `${sessionBundleCachePrefix}:${studySlug}:${sessionId}`;
}

function readCachedSessionBundle<T>(studySlug: string, sessionId: string) {
  if (typeof window === "undefined") {
    return null as T | null;
  }

  const raw = window.sessionStorage.getItem(getBundleCacheKey(studySlug, sessionId));
  if (!raw) {
    return null as T | null;
  }

  try {
    return JSON.parse(raw) as T;
  } catch {
    return null as T | null;
  }
}

function writeCachedSessionBundle<T>(studySlug: string, sessionId: string, bundle: T) {
  if (typeof window === "undefined") {
    return;
  }

  try {
    window.sessionStorage.setItem(getBundleCacheKey(studySlug, sessionId), JSON.stringify(bundle));
  } catch {
    // Ignore cache write failures. The network path still works.
  }
}

export function getCachedSessionBundle<T>(studySlug: string, sessionId: string) {
  return readCachedSessionBundle<T>(studySlug, sessionId);
}

export function cacheSessionBundle<T>(studySlug: string, sessionId: string, bundle: T) {
  writeCachedSessionBundle(studySlug, sessionId, bundle);
}

export function clearCachedSessionBundle(studySlug: string, sessionId: string) {
  if (typeof window === "undefined") {
    return;
  }

  window.sessionStorage.removeItem(getBundleCacheKey(studySlug, sessionId));
}

export function updateCachedSessionBundle<T>(studySlug: string, sessionId: string, updater: (bundle: T) => T) {
  const current = readCachedSessionBundle<T>(studySlug, sessionId);
  if (!current) {
    return null;
  }

  const next = updater(current);
  writeCachedSessionBundle(studySlug, sessionId, next);
  return next;
}

export async function createSessionRequest(studySlug: string, device: DeviceSnapshot, questionnaire?: ParticipantQuestionnaireInput | null) {
  const storageKey = `frances-create:${studySlug}`;
  let key = questionnaire ? localStorage.getItem(storageKey) : null;
  if (questionnaire && !key) {
    key = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(storageKey, key);
  }
  return readJson<CreateSessionResult>(
    await fetch("/api/session", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(key ? { "x-frances-creation-key": key } : {})
      },
      body: JSON.stringify({ studySlug, device, questionnaire })
    })
  );
}

export async function getSessionBundleRequest(sessionId: string) {
  await replayPendingAnswers(sessionId);
  const bundle = await readJson<SessionBundle>(await fetch(`/api/session/${sessionId}`, { cache: "no-store" }));
  cacheSessionBundle(bundle.session.studySlug, sessionId, bundle);
  return bundle;
}

// Persist each submitted answer before starting the network request.
const activeAnswers = new Set<string>();
export function persistPendingAnswer(url: string, body: string) {
  const key = `frances-pending:${url}:${body}`;
  window.localStorage.setItem(key, body);
  return key;
}
async function durableAnswerFetch(url: string, init: RequestInit) {
  const key = persistPendingAnswer(url, String(init.body));
  activeAnswers.add(key);
  try {
    const response = await fetch(url, { ...init, keepalive: true });
    if (response.ok) window.localStorage.removeItem(key);
    return response;
  } finally { activeAnswers.delete(key); }
}

export async function replayPendingAnswers(sessionId: string) {
  const prefix = `frances-pending:/api/session/${sessionId}/`;
  for (const key of Object.keys(window.localStorage).filter(key => key.startsWith(prefix))) {
    if (activeAnswers.has(key)) continue;
    const body = window.localStorage.getItem(key);
    if (!body) continue;
    const url = key.slice("frances-pending:".length, key.length - body.length - 1);
    await durableAnswerFetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body }).then(response => {
      // A participant who started before the NVLT gate may have an older pending
      // answer. Keep it queued until NVLT is saved, but allow the resume GET.
      if (process.env.NEXT_PUBLIC_REQUIRE_NVLT === "true" && response.status === 409) return;
      if (!response.ok) throw new Error("Pending answer could not be saved");
    });
  }
}

export async function updateSessionStatusRequest(sessionId: string, status: SessionStage) {
  const bundle = await readJson<SessionBundle>(
    await fetch(`/api/session/${sessionId}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ status })
    })
  );
  cacheSessionBundle(bundle.session.studySlug, sessionId, bundle);
  return bundle;
}

export async function submitComprehensionRequest(
  sessionId: string,
  trialIndex: number,
  answer: YesNoAnswer,
  responseTimeMs: number
) {
  return readJson<{ nextTrialIndex: number; completed: boolean }>(
    await durableAnswerFetch(`/api/session/${sessionId}/comprehension`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        trialIndex,
        answer,
        responseTimeMs
      })
    })
  );
}

export async function submitRecallRequest(
  sessionId: string,
  payload: {
    promptIndex: number;
    text: string;
    firstKeystrokeLatencyMs: number | null;
    totalResponseTimeMs: number;
    editCount: number;
    pasted: boolean;
    pasteCount: number;
  }
) {
  return readJson<{ response: RecallItemResponse }>(
    await durableAnswerFetch(`/api/session/${sessionId}/recall`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    })
  );
}

export async function submitDistractorRequest(
  sessionId: string,
  payload: {
    trialIndex: number;
    direction: DistractorDirection;
    sequenceLength: number;
    shownSequence: number[];
    responseSequence: number[];
    responseTimeMs: number;
  }
) {
  return readJson<{ correct: boolean }>(
    await durableAnswerFetch(`/api/session/${sessionId}/distractor`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    })
  );
}

export async function submitRecognitionRequest(
  sessionId: string,
  promptIndex: number,
  selectedOptionIndex: number,
  responseTimeMs: number
) {
  return readJson<{ nextPromptIndex: number; completed: boolean }>(
    await durableAnswerFetch(`/api/session/${sessionId}/recognition`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        promptIndex,
        selectedOptionIndex,
        responseTimeMs
      })
    })
  );
}

export async function submitMatchingRequest(
  sessionId: string,
  trialIndex: number,
  answer: MatchingAnswer,
  responseTimeMs: number
) {
  return readJson<{ nextTrialIndex: number; completed: boolean }>(
    await durableAnswerFetch(`/api/session/${sessionId}/matching`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        trialIndex,
        answer,
        responseTimeMs
      })
    })
  );
}

export async function sendTelemetryRequest(
  sessionId: string,
  event: Omit<ClientEvent, "createdAt" | "sessionId">
) {
  return readJson<{ ok: true }>(
    await fetch(`/api/session/${sessionId}/telemetry`, {
      method: "POST",
      keepalive: true,
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(event)
    })
  );
}

export function appendSessionToPath(path: string, sessionId: string) {
  return appendQueryParams(path, { session: sessionId });
}

export function getResolvedStudySessionId(studySlug: string, searchParams: { get(name: string): string | null }) {
  return searchParams.get("session") ?? getResumableSessionId(studySlug);
}

export function saveCurrentSessionId(studySlug: string, sessionId: string) {
  window.localStorage.setItem(`frances-session:${studySlug}`, sessionId);
}

export function getCurrentSessionId(studySlug: string) {
  return window.localStorage.getItem(`frances-session:${studySlug}`);
}

export function getResumableSessionId(studySlug: string) {
  return sessionResumeEnabled ? getCurrentSessionId(studySlug) : null;
}

export function isSessionResumeEnabled() {
  return sessionResumeEnabled;
}

export function clearCurrentSessionId(studySlug: string) {
  window.localStorage.removeItem(`frances-session:${studySlug}`);
}
