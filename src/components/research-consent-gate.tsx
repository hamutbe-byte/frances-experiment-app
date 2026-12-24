"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { useResolvedContent } from "@/components/content-provider";
import { EditableContentText } from "@/components/editable-content-text";
import { StartPhaseClient } from "@/components/start-phase-client";
import { researchConsentText } from "@/content/research-consent-text";
import { buildStudyPath, getCurrentSessionId, getSessionBundleRequest, saveCurrentSessionId } from "@/lib/session-client";
import { resumePath } from "@/lib/resume-path";

interface ResearchConsentGateProps {
  studySlug: string;
  alwaysShow?: boolean;
}

export function ResearchConsentGate({ studySlug, alwaysShow = false }: ResearchConsentGateProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { snapshot } = useResolvedContent();
  const consentText = snapshot.researchConsentText as typeof researchConsentText;
  const storageKey = `research-consent-v1:${studySlug}`;
  const [checking, setChecking] = useState(true);
  const [resumeError, setResumeError] = useState(false);
  const [hasConsented, setHasConsented] = useState(() => {
    if (typeof window === "undefined") {
      return false;
    }

    return window.localStorage.getItem(storageKey) === "accepted";
  });

  useEffect(() => {
    const id = searchParams.get("session") ?? getCurrentSessionId(studySlug);
    if (alwaysShow || process.env.NEXT_PUBLIC_ENABLE_DEV_TOOLS === "true" || !id) { setChecking(false); return; }
    let cancelled = false;
    void getSessionBundleRequest(id).then(bundle => {
      if (cancelled) return;
      if (bundle.questionnaire) {
        saveCurrentSessionId(studySlug, id);
        router.replace(resumePath(bundle));
      } else setChecking(false);
    }).catch(() => { if (!cancelled) { setChecking(false); setResumeError(true); } });
    return () => { cancelled = true; };
  }, [alwaysShow, router, searchParams, studySlug]);

  if (checking) return <p className="status">בודק השתתפות קיימת...</p>;
  if (resumeError) return <section className="panel"><p>לא ניתן לשחזר את ההשתתפות. נסו שוב או פנו לחוקר לקבלת קישור חזרה.</p><button className="button" onClick={() => window.location.reload()}>נסו שוב</button></section>;

  if (hasConsented && !alwaysShow) {
    return <StartPhaseClient studySlug={studySlug} consentAcceptedAt={window.localStorage.getItem(storageKey + ":at") ?? undefined} />;
  }

  return (
    <section className="consent-card panel">
      <EditableContentText contentKey="researchConsentText.title" tag="h1">
        {consentText.title}
      </EditableContentText>
      <article className="consent-document" dir="rtl">
        <EditableContentText contentKey="researchConsentText.greeting" tag="p">{consentText.greeting}</EditableContentText>
        <EditableContentText contentKey="researchConsentText.studyDescription" tag="p">{consentText.studyDescription}</EditableContentText>
        <EditableContentText contentKey="researchConsentText.voluntaryParticipation" tag="p">{consentText.voluntaryParticipation}</EditableContentText>
        <EditableContentText contentKey="researchConsentText.privacy" tag="p">{consentText.privacy}</EditableContentText>
        <EditableContentText contentKey="researchConsentText.confirmation" tag="p">{consentText.confirmation}</EditableContentText>
        <EditableContentText contentKey="researchConsentText.thanks" tag="p" className="consent-thanks">{consentText.thanks}</EditableContentText>
      </article>
      <div className="actions consent-actions">
        <button
          type="button"
          className="button"
          onClick={() => {
            window.localStorage.setItem(storageKey, "accepted");
            window.localStorage.setItem(storageKey + ":at", new Date().toISOString());
            setHasConsented(true);
            if (alwaysShow) {
              router.push(buildStudyPath(studySlug, "start"));
            }
          }}
        >
          <EditableContentText contentKey="researchConsentText.acceptButton" tag="span">
            {consentText.acceptButton}
          </EditableContentText>
        </button>
      </div>
    </section>
  );
}
