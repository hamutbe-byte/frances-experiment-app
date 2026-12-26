import { Suspense } from "react";
import { NvltTestClient } from "@/components/nvlt-test-client";
import { StudyFrame } from "@/components/study-frame";
import { getConfiguredNvltLevels } from "@/lib/nvlt";

export default function NvltFollowUpPage() {
  return <StudyFrame dir="rtl"><Suspense fallback={null}><NvltTestClient levels={getConfiguredNvltLevels()} followUp /></Suspense></StudyFrame>;
}
