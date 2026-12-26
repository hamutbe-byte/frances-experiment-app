import type { SessionBundle } from "@/lib/types";
import { displayCountryName } from "@/content/country-options";

export function escapeCsv(value: string | number | boolean | null | undefined) {
  const normalised = value ?? "";
  const text = typeof normalised === "string" && /^\s*[=+@-]/.test(normalised)
    ? "'" + normalised : String(normalised);
  if (text.includes(",") || text.includes("\"") || text.includes("\n") || text.includes("\r")) {
    return `"${text.replace(/"/g, "\"\"")}"`;
  }
  return text;
}

export function bundlesToCsv(bundles: SessionBundle[]) {
  const lines = [
    [
      "session_id",
      "version_id",
      "status",
      "participant_age",
      "participant_gender",
      "participant_academic_english_placement",
      "participant_english_course_level",
      "participant_country_of_birth",
      "participant_age_at_immigration",
      "participant_immigration_country",
      "participant_immigration_years",
      "participant_languages",
      "device_type",
      "created_at",
      "completed_at",
      "comprehension_count",
      "distractor_count",
      "recall_count",
      "recognition_count",
      "matching_count",
      "telemetry_count",
      "participant_writing_preference",
      "participant_listening_preference",
      "participant_has_attention_disorder",
      "participant_mother_tongue_exposure_age",
      "edit_mode_deployment",
      "automated_test",
      "first_name", "last_name", "years_of_education", "consent_accepted_at", "questionnaire_duration_seconds"
    ].join(",")
  ];

  for (const bundle of bundles) {
    lines.push(
      [
        bundle.session.id,
        bundle.session.versionId,
        bundle.session.status,
        bundle.questionnaire?.age,
        bundle.questionnaire?.gender,
        bundle.questionnaire?.academicEnglishPlacement,
        bundle.questionnaire?.englishCourseLevel,
        displayCountryName(bundle.questionnaire?.countryOfBirth),
        bundle.questionnaire?.ageAtImmigration,
        displayCountryName(bundle.questionnaire?.immigrationCountry),
        bundle.questionnaire?.immigrationYears,
        bundle.questionnaire?.languagesByDominance.join(" | "),
        bundle.session.device.deviceType,
        bundle.session.createdAt,
        bundle.session.completedAt,
        bundle.comprehension.length,
        bundle.distractor.length,
        bundle.recall.length,
        bundle.recognition.length,
        bundle.matching.length,
        bundle.telemetry.length,
        bundle.questionnaire?.writingPreference?.filter((entry) => entry.language || entry.percentage)
          .map((entry) => `${entry.language}: ${entry.percentage}`).join(" | "),
        bundle.questionnaire?.listeningPreference?.filter((entry) => entry.language || entry.percentage)
          .map((entry) => `${entry.language}: ${entry.percentage}`).join(" | "),
        bundle.questionnaire?.hasAttentionDisorder == null ? undefined : bundle.questionnaire.hasAttentionDisorder ? "yes" : "no",
        bundle.questionnaire?.languageProfiles[0]?.motherTongueExposureAge,
        bundle.session.device.editModeDeployment,
        bundle.session.device.automatedTest,
        bundle.questionnaire?.firstName,
        bundle.questionnaire?.lastName,
        bundle.questionnaire?.yearsOfEducation,
        bundle.questionnaire?.consentAcceptedAt,
        bundle.questionnaire?.questionnaireDurationMs == null ? undefined : bundle.questionnaire.questionnaireDurationMs / 1000
      ]
        .map(escapeCsv)
        .join(",")
    );
  }

  return lines.join("\n");
}

export function bundlesToResponsesCsv(bundles: SessionBundle[]) {
  const lines = [
    [
      "session_id",
      "phase",
      "item_index",
      "pseudoword",
      "picture_id",
      "condition",
      "answer",
      "correct",
      "response_time_seconds",
      "text",
      "selected_option",
      "paste_count",
      "timestamp"
    ].join(",")
  ];

  for (const bundle of bundles) {
    for (const response of bundle.comprehension) {
      lines.push(
        [
          bundle.session.id,
          "comprehension",
          response.trialIndex,
          "",
          "",
          "",
          response.answer,
          response.correct,
          response.responseTimeMs / 1000,
          "",
          "",
          "",
          response.answeredAt
        ]
          .map(escapeCsv)
          .join(",")
      );
    }

    for (const response of bundle.recall) {
      lines.push(
        [
          bundle.session.id,
          "recall",
          response.promptIndex,
          response.pseudoword,
          "",
          "",
          "",
          "",
          response.totalResponseTimeMs / 1000,
          response.text,
          "",
          response.pasteCount,
          response.submittedAt
        ]
          .map(escapeCsv)
          .join(",")
      );
    }

    for (const response of bundle.distractor) {
      lines.push(
        [
          bundle.session.id,
          "distractor",
          response.trialIndex,
          "",
          "",
          response.direction,
          response.responseSequence.join("-"),
          response.correct,
          response.responseTimeMs / 1000,
          response.shownSequence.join("-"),
          response.sequenceLength,
          "",
          response.answeredAt
        ]
          .map(escapeCsv)
          .join(",")
      );
    }

    for (const response of bundle.recognition) {
      lines.push(
        [
          bundle.session.id,
          "recognition",
          response.promptIndex,
          response.pseudoword,
          "",
          "",
          "",
          response.correct,
          response.responseTimeMs / 1000,
          "",
          response.selectedOptionText,
          "",
          response.answeredAt
        ]
          .map(escapeCsv)
          .join(",")
      );
    }

    for (const response of bundle.matching) {
      lines.push(
        [
          bundle.session.id,
          "matching",
          response.trialIndex,
          "",
          response.pictureId,
          response.condition,
          response.answer,
          response.correct,
          response.responseTimeMs / 1000,
          "",
          "",
          "",
          response.answeredAt
        ]
          .map(escapeCsv)
          .join(",")
      );
    }
  }

  return lines.join("\n");
}
