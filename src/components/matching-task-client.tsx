"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { BilingualInstructionText } from "@/components/bilingual-instruction-text";
import { useResolvedContent } from "@/components/content-provider";
import { EditableContentText } from "@/components/editable-content-text";
import { formatContent } from "@/lib/content";
import { buildStudyPathWithSession, clearCachedSessionBundle, persistPendingAnswer, submitMatchingRequest, updateCachedSessionBundle } from "@/lib/session-client";
import { getStudyOrThrow } from "@/lib/study";
import { useStageTelemetry } from "@/lib/telemetry";
import { flushAnswers, queueAnswer } from "@/lib/answer-writes";
import type { MatchingTrial, SessionBundle } from "@/lib/types";
import { useStudySessionBundle } from "@/components/use-study-session-bundle";

interface MatchingTaskClientProps {
  studySlug: string;
}

export function MatchingTaskClient({ studySlug }: MatchingTaskClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { snapshot } = useResolvedContent();
  const appText = snapshot.appText as typeof import("@/content/app-text").appText;
  const instructionText = snapshot.instructionText as typeof import("@/content/instruction-text").instructionText;
  const { sessionId, bundle, error: sessionError } = useStudySessionBundle({
    studySlug,
    stage: "matching",
    loadErrorMessage: appText.study.matching.loadError,
    stageErrorMessage: appText.study.matching.loadError
  });
  const [trial, setTrial] = useState<MatchingTrial | null>(null);
  const [matchingOrder, setMatchingOrder] = useState<number[]>([]);
  const [answeredTrialIndexes, setAnsweredTrialIndexes] = useState<Set<number>>(new Set());
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [isFinished, setIsFinished] = useState(false);
  const [retry, setRetry] = useState<(() => void) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const study = useMemo(() => getStudyOrThrow(studySlug), [studySlug]);
  const initializedSession = useRef<string | null>(null);

  useStageTelemetry(sessionId, "matching");

  function trialByIndex(trialIndex: number) {
    return study.matchingTrials.find((entry) => entry.trialIndex === trialIndex) ?? null;
  }

  function firstUnansweredTrial(answered: Set<number>, order = matchingOrder) {
    const nextTrialIndex = order.find((trialIndex) => !answered.has(trialIndex));
    return nextTrialIndex ? trialByIndex(nextTrialIndex) : null;
  }

  function showTrial(nextTrial: MatchingTrial | null, order = matchingOrder) {
    if (!nextTrial) {
      setTrial(null);
      return;
    }

    setTrial(nextTrial);
    setStartedAt(performance.now());
    const nextOrderPosition = order.indexOf(nextTrial.trialIndex) + 1;
    const followingTrialIndex = order[nextOrderPosition];
    const followingTrial = followingTrialIndex ? trialByIndex(followingTrialIndex) : null;
    if (followingTrial) {
      const image = new window.Image();
      image.src = followingTrial.imagePath;
    }
  }

  useEffect(() => {
    if (!bundle) {
      return;
    }

    if (bundle.session.status === "complete") {
      setTrial(null);
      setStartedAt(null);
      setIsFinished(true);
      return;
    }
    if (initializedSession.current === bundle.session.id) return;
    initializedSession.current = bundle.session.id;

    const order = bundle.session.matchingTrialOrder.length > 0 ? bundle.session.matchingTrialOrder : study.matchingTrials.map((entry) => entry.trialIndex);
    const answered = new Set(bundle.matching.map((entry) => entry.trialIndex));
    setMatchingOrder(order);
    setAnsweredTrialIndexes(answered);
    const nextTrial = searchParams.get("devJump") === "1" ? trialByIndex(order[0]) : firstUnansweredTrial(answered, order);
    if (!nextTrial) {
      setIsFinished(true);
      return;
    }
    showTrial(nextTrial, order);
  }, [bundle, searchParams, study.matchingTrials, studySlug]);

  async function submitAnswer(answer: "yes" | "no") {
    if (retry || isFinished || !sessionId || !trial || startedAt === null || isPending) {
      return;
    }

    setIsPending(true);
    setError(null);
    const responseTimeMs = Math.max(1, Math.round(performance.now() - startedAt));
    const nextAnswered = new Set(answeredTrialIndexes);
    nextAnswered.add(trial.trialIndex);
    const nextTrial = firstUnansweredTrial(nextAnswered);
    const completed = !nextTrial;
    const write = () => submitMatchingRequest(sessionId, trial.trialIndex, answer, responseTimeMs);
    if (completed) {
      persistPendingAnswer(`/api/session/${sessionId}/matching`, JSON.stringify({ trialIndex: trial.trialIndex, answer, responseTimeMs }));
      const finish = async () => {
        setRetry(null);
        setIsPending(true);
        try {
          await flushAnswers(sessionId);
          const result = await write();
          if (!result.completed) throw new Error("Incomplete session");
          clearCachedSessionBundle(studySlug, sessionId);
          setIsFinished(true);
          setTrial(null);
          setStartedAt(null);
        } catch {
          setRetry(() => finish);
        } finally {
          setIsPending(false);
        }
      };
      await finish();
      return;
    }
    queueAnswer(sessionId, write);

    updateCachedSessionBundle<SessionBundle>(studySlug, sessionId, (current) => {
      if (current.matching.some((entry) => entry.trialIndex === trial.trialIndex)) {
        return current;
      }

      return {
        ...current,
        matching: [
          ...current.matching,
          {
            sessionId,
            trialIndex: trial.trialIndex,
            pictureId: trial.pictureId,
            condition: trial.condition,
            answer,
            correct: trial.correctAnswer === answer,
            responseTimeMs,
            answeredAt: new Date().toISOString()
          }
        ],
        session: {
          ...current.session,
          status: "matching",
          updatedAt: new Date().toISOString()
        }
      };
    });

    setAnsweredTrialIndexes(nextAnswered);
    showTrial(nextTrial);
    setIsPending(false);
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() === "j") {
        event.preventDefault();
        void submitAnswer("yes");
      }

      if (event.key.toLowerCase() === "f") {
        event.preventDefault();
        void submitAnswer("no");
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isFinished, isPending, retry, sessionId, startedAt, trial]);

  if (retry) {
    return <section className="panel error-card">
      <p role="alert">{appText.study.matching.saveError}</p>
      <button type="button" className="button" onClick={retry}>נסו שוב</button>
    </section>;
  }

  if (sessionError || error) {
    return (
      <section className="panel error-card">
        <p className="status">{sessionError ?? error}</p>
      </section>
    );
  }

  if (isFinished) {
    return (
      <section className="panel screen-panel">
        <EditableContentText contentKey="appText.study.matching.finishedTitle" tag="p" className="status">
          {appText.study.matching.finishedTitle}
        </EditableContentText>
        <p>{appText.study.matching.finishedDescription}</p>
      </section>
    );
  }

  if (!trial) {
    return (
      <section className="panel">
        <p className="status">{appText.study.matching.loading}</p>
      </section>
    );
  }

  const currentTrialPosition = Math.max(1, matchingOrder.indexOf(trial.trialIndex) + 1);

  return (
    <section className="panel matching-panel screen-panel study-stage-panel">
      <div className="matching-stimulus">
        <img src={trial.imagePath} alt="" className="matching-image" draggable={false} />
        <div className="matching-word" dir="ltr">
          {trial.displayWord}
        </div>
      </div>

      <section className="question-block">
        <div className="question-label instruction-bilingual">
          <BilingualInstructionText
            labelContentKey="instructionText.study.matching.questionLabel"
            englishContentKey="instructionText.study.matching.questionLabelEnglish"
            label={instructionText.study.matching.questionLabel}
            english={instructionText.study.matching.questionLabelEnglish}
          />
        </div>
        <div className="answer-grid">
          <button type="button" className="button answer-button" onClick={() => submitAnswer("yes")} disabled={isPending}>
            <strong>Yes</strong>
          </button>
          <button type="button" className="button answer-button" onClick={() => submitAnswer("no")} disabled={isPending}>
            <strong>No</strong>
          </button>
        </div>
      </section>

      <EditableContentText contentKey="appText.study.matching.progressLabel" tag="p" className="study-progress study-progress-bottom matching-progress">
        {formatContent(appText.study.matching.progressLabel, {
          current: currentTrialPosition,
          total: study.matchingTrials.length
        })}
      </EditableContentText>
    </section>
  );
}
