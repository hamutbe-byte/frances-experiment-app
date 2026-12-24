"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { resumePath } from "@/lib/resume-path";
import { hasCompletedNvlt, nvltSessionPath } from "@/lib/nvlt-gate";

import {
  clearCachedSessionBundle,
  clearCurrentSessionId,
  getCachedSessionBundle,
  getResolvedStudySessionId,
  getSessionBundleRequest,
  updateSessionStatusRequest
} from "@/lib/session-client";
import type { SessionBundle, SessionStage } from "@/lib/types";

interface UseStudySessionBundleOptions {
  studySlug: string;
  stage: SessionStage;
  loadErrorMessage: string;
  stageErrorMessage: string;
}

interface UseStudySessionBundleResult {
  sessionId: string | null;
  bundle: SessionBundle | null;
  error: string | null;
  isResolvingSession: boolean;
}

export function useStudySessionBundle({
  studySlug,
  stage,
  loadErrorMessage,
  stageErrorMessage
}: UseStudySessionBundleOptions): UseStudySessionBundleResult {
  const searchParams = useSearchParams();
  const [sessionId, setSessionId] = useState<string | null>(searchParams.get("session"));
  const [bundle, setBundle] = useState<SessionBundle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isResolvingSession, setIsResolvingSession] = useState(true);

  useEffect(() => {
    const resolvedSessionId = getResolvedStudySessionId(studySlug, searchParams);
    if (!resolvedSessionId) {
      setSessionId(null);
      setBundle(null);
      setIsResolvingSession(true);
      return;
    }

    setSessionId(resolvedSessionId);
    const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    const directEntry = process.env.NEXT_PUBLIC_ENABLE_DEV_TOOLS !== "true" &&
      !!navigation && new URL(navigation.name).pathname === window.location.pathname;
    const cachedBundle = directEntry ? null : getCachedSessionBundle<SessionBundle>(studySlug, resolvedSessionId);
    const requireNvlt = process.env.NEXT_PUBLIC_REQUIRE_NVLT === "true";
    const usableCache = cachedBundle && (!requireNvlt || cachedBundle.session.status === "complete" || hasCompletedNvlt(cachedBundle.questionnaire));
    setError(null);
    if (usableCache) {
      setBundle(cachedBundle);
      setIsResolvingSession(false);
    } else {
      setBundle(null);
      setIsResolvingSession(true);
    }
    let cancelled = false;

    void getSessionBundleRequest(resolvedSessionId)
      .then((result) => {
        if (!cancelled) {
          if (requireNvlt && result.session.status !== "complete" && !hasCompletedNvlt(result.questionnaire)) {
            location.replace(result.questionnaire ? nvltSessionPath(studySlug, resolvedSessionId) : `/study/${studySlug}/start?session=${encodeURIComponent(resolvedSessionId)}`);
            return;
          }
          if (directEntry && result.questionnaire) {
            const target = resumePath(result);
            if (new URL(target, location.origin).pathname !== location.pathname) {
              location.replace(target);
              return;
            }
          }
          setBundle(result);
          setIsResolvingSession(false);
          if (requireNvlt && !directEntry && result.session.status !== "complete") {
            void updateSessionStatusRequest(resolvedSessionId, stage).catch(caughtError => {
              if (!cancelled && !usableCache) setError(caughtError instanceof Error ? caughtError.message : stageErrorMessage);
            });
          }
        }
      })
      .catch((caughtError) => {
        const message = caughtError instanceof Error ? caughtError.message : loadErrorMessage;
        const isMissingSession = message.toLowerCase().includes("not found");

        if (!cancelled && !usableCache) {
          if (isMissingSession && process.env.NEXT_PUBLIC_ENABLE_DEV_TOOLS === "true") {
            clearCurrentSessionId(studySlug);
            clearCachedSessionBundle(studySlug, resolvedSessionId);
            window.location.replace(window.location.pathname);
            return;
          }

          setError(message);
          setIsResolvingSession(false);
        }
      })
      .finally(() => {
        if (!cancelled && usableCache) {
          setIsResolvingSession(false);
        }
      });

    if (!requireNvlt && !directEntry) void updateSessionStatusRequest(resolvedSessionId, stage).catch((caughtError) => {
      if (!cancelled && !cachedBundle) {
        setError(caughtError instanceof Error ? caughtError.message : stageErrorMessage);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [loadErrorMessage, searchParams, stage, stageErrorMessage, studySlug]);

  return { sessionId, bundle, error, isResolvingSession };
}
