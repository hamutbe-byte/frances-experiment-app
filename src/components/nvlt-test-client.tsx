"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { appendQueryParams } from "@/lib/study-paths";
import { useRouter, useSearchParams } from "next/navigation";

import { useResolvedContent } from "@/components/content-provider";
import { EditableContentText } from "@/components/editable-content-text";
import { formatContent } from "@/lib/content";
import { getSessionBundleRequest, buildStudyPathWithSession } from "@/lib/session-client";
import { getDefaultStudySlug } from "@/lib/study";
import { hasCompletedNvlt } from "@/lib/nvlt-gate";
import { resumePath } from "@/lib/resume-path";
import { enqueueNvltCheckpoint, flushNvltCheckpoints } from "@/lib/nvlt-checkpoint-queue";
import type { NvltLevel, NvltQuestion } from "@/lib/nvlt";
import type { ParticipantQuestionnaire } from "@/lib/types";

interface NvltTestClientProps {
  levels: NvltLevel[];
  followUp?: boolean;
}

interface FlatQuestion {
  levelId: string;
  question: NvltQuestion;
}

type AnswerMap = Record<string, number>;

const exampleQuestion = {
  words: ["game", "island", "mouth", "movie", "song", "yard"],
  prompts: [
    "land with water all around it",
    "part of your body used for eating and talking",
    "piece of music"
  ]
} as const;
const exampleAnswers = [2, 3, 5] as const;

function makeAnswerKey(levelId: string, questionOrder: number, promptIndex: number) {
  return `${levelId}:${questionOrder}:${promptIndex}`;
}

export function NvltTestClient({ levels, followUp = false }: NvltTestClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { snapshot } = useResolvedContent();
  const appText = snapshot.appText as typeof import("@/content/app-text").appText;
  const instructionText = snapshot.instructionText as typeof import("@/content/instruction-text").instructionText;
  const [questionIndex, setQuestionIndex] = useState(-1);
  const [answers, setAnswers] = useState<AnswerMap>({});
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const enteredAt = useRef(0);
  const durations = useRef<number[]>([]);
  const draftKey = `frances-nvlt-${followUp ? "follow-up-" : ""}draft:${searchParams.get("session") ?? "preview"}`;
  const pendingKey = `${draftKey}:pending`;
  const [restored, setRestored] = useState(false);
  const [finished, setFinished] = useState(false);
  useEffect(() => {
    try {
      const draft = JSON.parse(localStorage.getItem(draftKey) ?? "null");
      if (draft) {
        setQuestionIndex(draft.index);
        setAnswers(draft.answers);
        durations.current = draft.durations;
      }
    } catch { /* Invalid draft. */ }
    enteredAt.current = performance.now();
    const id = searchParams.get("session");
    if (followUp) {
      if (!id) { setFailed(true); return; }
      void flushNvltCheckpoints(localStorage, pendingKey).then(() => fetch(`/api/session/${encodeURIComponent(id)}/nvlt-follow-up`, { cache: "no-store" })).then(async response => {
        if (!response.ok) throw new Error("Invalid follow-up link");
        const state = await response.json() as { nvlt: ParticipantQuestionnaire["nvlt"]; completed: boolean };
        if (state.completed) { localStorage.removeItem(draftKey); setFinished(true); return; }
        if (!localStorage.getItem(draftKey) && state.nvlt?.nextQuestionIndex !== undefined) {
          const saved: AnswerMap = {};
          state.nvlt.questions.forEach(row => row.selections.forEach((value, j) => { if (value !== null) saved[makeAnswerKey(row.level, row.order, j)] = value - 1; }));
          setAnswers(saved); setQuestionIndex(state.nvlt.nextQuestionIndex); durations.current = state.nvlt.questions.map(row => row.durationMs);
        }
        setRestored(true);
      }).catch(() => setFailed(true));
      return;
    }
    if (process.env.NEXT_PUBLIC_REQUIRE_NVLT === "true" && !id) return;
    const localDraftExists = Boolean(localStorage.getItem(draftKey));
    if (id && (!localDraftExists || process.env.NEXT_PUBLIC_REQUIRE_NVLT === "true")) {
      void flushNvltCheckpoints(localStorage, pendingKey).then(() => getSessionBundleRequest(id)).then(bundle => {
        if (process.env.NEXT_PUBLIC_REQUIRE_NVLT === "true" && (bundle.session.status === "complete" || hasCompletedNvlt(bundle.questionnaire))) {
          localStorage.removeItem(draftKey);
          router.replace(resumePath(bundle));
          return;
        }
        const nvlt = bundle.questionnaire?.nvlt;
        if (!localDraftExists && nvlt?.nextQuestionIndex !== undefined) {
          const saved: AnswerMap = {};
          nvlt.questions.forEach(row => row.selections.forEach((value, j) => {
            if (value !== null) saved[makeAnswerKey(row.level, row.order, j)] = value - 1;
          }));
          setAnswers(saved);
          setQuestionIndex(nvlt.nextQuestionIndex);
          durations.current = nvlt.questions.map(row => row.durationMs);
        }
        setRestored(true);
      }).catch(() => setFailed(true));
    } else setRestored(true);
  }, [draftKey]);
  useEffect(() => {
    if (restored && !finished) localStorage.setItem(draftKey, JSON.stringify({ index: questionIndex, answers, durations: durations.current }));
  }, [restored, draftKey, questionIndex, answers, finished]);

  const questions = useMemo<FlatQuestion[]>(() => {
    return levels.flatMap((level) =>
      level.questions.map((question) => ({
        levelId: level.id,
        question
      }))
    );
  }, [levels]);

  if (finished) return <section className="panel"><h2>תודה על השלמת המשימה</h2><p>תשובות ה-NVLT נשמרו. אין צורך לבצע משימות נוספות.</p></section>;

  const showingExample = questionIndex < 0;
  const activeEntry = showingExample ? null : questions[questionIndex] ?? null;

  if (!showingExample && !activeEntry) {
    return (
      <section className="panel">
        <p className="status">{appText.nvlt.emptyState}</p>
      </section>
    );
  }

  const nextPath = followUp ? null : process.env.NEXT_PUBLIC_REQUIRE_NVLT === "true" && searchParams.get("session")
    ? buildStudyPathWithSession(getDefaultStudySlug(), "learn/1", searchParams.get("session")!) : searchParams.get("next");
  const isLastQuestion = !showingExample && questionIndex >= questions.length - 1;

  function recordTime() {
    const now = performance.now();
    if (enteredAt.current && questionIndex >= 0) {
      durations.current[questionIndex] = (durations.current[questionIndex] ?? 0) + Math.round(now - enteredAt.current);
    }
    enteredAt.current = now;
  }

  async function advance() {
    recordTime();
    const session = searchParams.get("session");
    if (!session) {
      if (process.env.NEXT_PUBLIC_REQUIRE_NVLT === "true") return;
      if (!isLastQuestion) setQuestionIndex(questionIndex + 1);
      else if (nextPath) router.push(nextPath);
      return;
    }
    if (isLastQuestion) setSaving(true);
    setFailed(false);
    try {
      const url = "/api/session/" + encodeURIComponent(session) + (followUp ? "/nvlt-follow-up" : "/nvlt") + "?nextQuestionIndex=" + (questionIndex + 1);
      const body = JSON.stringify(questions.map(({ levelId, question }, i) => ({
          level: levelId, order: question.order, durationMs: durations.current[i] ?? 0,
          selections: question.prompts.map((_, j) => {
            const value = answers[makeAnswerKey(levelId, question.order, j)];
            return value === undefined ? null : value + 1;
          })
        })));
      enqueueNvltCheckpoint(localStorage, pendingKey, url, body);
      if (!isLastQuestion) {
        localStorage.setItem(draftKey, JSON.stringify({ index: questionIndex + 1, answers, durations: durations.current }));
        setQuestionIndex(questionIndex + 1);
        void flushNvltCheckpoints(localStorage, pendingKey).catch(() => setFailed(true));
        return;
      }
      // Do not enter learning (or finish a follow-up) until all pages are durable.
      await flushNvltCheckpoints(localStorage, pendingKey);
      localStorage.removeItem(draftKey);
      if (followUp) { setFinished(true); setSaving(false); return; }
      if (nextPath) router.push(appendQueryParams(nextPath, { session }));
    } catch {
      setFailed(true);
      setSaving(false);
    }
  }

  function updateAssignment(promptIndex: number, nextWordIndex: number | null) {
    if (!activeEntry) {
      return;
    }

    const { levelId, question: activeQuestion } = activeEntry;

    setAnswers((current) => {
      const next = { ...current };

      activeQuestion.prompts.forEach((_, index) => {
        const key = makeAnswerKey(levelId, activeQuestion.order, index);
        if (nextWordIndex !== null && next[key] === nextWordIndex) {
          delete next[key];
        }
      });

      const targetKey = makeAnswerKey(levelId, activeQuestion.order, promptIndex);
      if (nextWordIndex === null) {
        delete next[targetKey];
      } else {
        next[targetKey] = nextWordIndex;
      }

      return next;
    });
  }

  if (!restored) return <p className="status">{failed ? "טעינת ההתקדמות נכשלה. רעננו את הדף." : "טוען התקדמות..."}</p>;

  return (
    <section className="nvlt-stage">
      {showingExample ? (
        <div className="panel nvlt-sheet-panel nvlt-example-panel nvlt-task-panel">
          <section className="nvlt-example" aria-label={instructionText.nvlt.exampleTitle}>
            <div className="nvlt-example-header">
              <EditableContentText contentKey="instructionText.nvlt.exampleTitle" tag="strong" className="nvlt-example-title">
                {instructionText.nvlt.exampleTitle}
              </EditableContentText>
              <EditableContentText contentKey="instructionText.nvlt.exampleSubtitle" tag="p" className="status nvlt-example-instructions">
                {instructionText.nvlt.exampleSubtitle}
              </EditableContentText>
            </div>

            <div className="nvlt-example-body">
              <div className="nvlt-sheet nvlt-drag-sheet" dir="ltr">
                <div className="nvlt-worksheet">
                  <div className="nvlt-word-bank" aria-label={instructionText.nvlt.wordBankAriaLabel}>
                    {exampleQuestion.words.map((word, index) => (
                      <div key={`example-word-${word}`} className="nvlt-word-chip">
                        <span className="nvlt-word-number">{index + 1}.</span>
                        <span>{word}</span>
                      </div>
                    ))}
                  </div>

                  <div className="nvlt-prompt-list">
                    {exampleQuestion.prompts.map((prompt, promptIndex) => (
                      <div key={`example-prompt-${prompt}`} className="nvlt-prompt-row">
                        <div className="nvlt-select-wrap">
                          <div className="nvlt-number-input nvlt-number-input-readonly" aria-label={instructionText.nvlt.exampleAnswerLabel}>
                            {exampleAnswers[promptIndex]}
                          </div>
                        </div>
                        <p className="nvlt-prompt-text">{prompt}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="actions nvlt-page-controls nvlt-example-actions">
              <button type="button" className="button button-secondary" onClick={() => { recordTime(); setQuestionIndex(0); }}>
                <EditableContentText contentKey="appText.nvlt.nextButton" tag="span">
                  {appText.nvlt.nextButton}
                </EditableContentText>
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {activeEntry ? (
        <div className="panel nvlt-sheet-panel screen-panel nvlt-task-panel nvlt-question-panel">
          <EditableContentText contentKey="appText.nvlt.progressTitle" tag="strong" className="nvlt-page-title">
            {formatContent(appText.nvlt.progressTitle, { current: questionIndex + 1, total: questions.length })}
          </EditableContentText>

          <EditableContentText contentKey="instructionText.nvlt.pageSubtitle" tag="p" className="status">
            {instructionText.nvlt.pageSubtitle}
          </EditableContentText>

          <div className="nvlt-sheet nvlt-drag-sheet" dir="ltr">
            <div className="nvlt-worksheet">
              <div className="nvlt-word-bank" aria-label={instructionText.nvlt.wordBankAriaLabel}>
                {activeEntry.question.words.map((word, wordIndex) => (
                  <div key={word} className="nvlt-word-chip">
                    <span className="nvlt-word-number">{wordIndex + 1}.</span>
                    <span>{word}</span>
                  </div>
                ))}
              </div>

              <div className="nvlt-prompt-list">
                {activeEntry.question.prompts.map((prompt, promptIndex) => {
                  const selectedWordIndex = answers[makeAnswerKey(activeEntry.levelId, activeEntry.question.order, promptIndex)];
                  const inputValue = selectedWordIndex === undefined ? "" : String(selectedWordIndex + 1);

                  return (
                    <div key={`${activeEntry.question.order}-${promptIndex}`} className="nvlt-prompt-row">
                      <label className="nvlt-select-wrap">
                        <EditableContentText contentKey="instructionText.nvlt.inputSrLabel" tag="span" className="sr-only">
                          {formatContent(instructionText.nvlt.inputSrLabel, { prompt })}
                        </EditableContentText>
                        <input
                          type="text"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          maxLength={String(activeEntry.question.words.length).length}
                          className="nvlt-number-input"
                          disabled={saving}
                          value={inputValue}
                          onChange={(event) => {
                            const value = event.target.value.replace(/\D/g, "");
                            if (value === "") {
                              updateAssignment(promptIndex, null);
                              return;
                            }

                            const numericValue = Number(value);
                            if (numericValue >= 1 && numericValue <= activeEntry.question.words.length) {
                              updateAssignment(promptIndex, numericValue - 1);
                            }
                          }}
                          aria-label={formatContent(instructionText.nvlt.inputAriaLabel, { prompt })}
                        />
                      </label>
                      <p className="nvlt-prompt-text">{prompt}</p>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {failed && <p role="alert">השמירה נכשלה. נסו שוב.</p>}
          <div className="actions nvlt-page-controls nvlt-bottom-controls">
            <button
              type="button"
              className="button button-secondary"
              onClick={() => { recordTime(); setQuestionIndex((current) => Math.max(-1, current - 1)); }}
              disabled={saving || questionIndex < 0}
            >
              <EditableContentText contentKey="appText.nvlt.previousButton" tag="span">
                {appText.nvlt.previousButton}
              </EditableContentText>
            </button>
            <button
              type="button"
              className="button button-secondary"
              onClick={advance}
              disabled={saving || (isLastQuestion && !nextPath && !followUp)}
            >
              <EditableContentText
                contentKey={
                  isLastQuestion
                    ? nextPath
                      ? "appText.nvlt.continueToExperimentButton"
                      : "appText.nvlt.finishButton"
                    : "appText.nvlt.nextButton"
                }
                tag="span"
              >
                {isLastQuestion
                  ? nextPath
                    ? appText.nvlt.continueToExperimentButton
                    : appText.nvlt.finishButton
                  : appText.nvlt.nextButton}
              </EditableContentText>
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
