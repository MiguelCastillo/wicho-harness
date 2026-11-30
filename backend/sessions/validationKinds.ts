// The kinds of answer validation the server offers (Settings → Agent,
// "Validation loop"): how the agent checks its own main-chat replies. A
// dynamic kind asks a model to review the reply (today's singleCheck); a
// static kind would run checks such as tests or a build. The server
// owns this list and sends it with the preferences answer; the page only draws
// it. The chosen kind is saved by id in the `answerValidation` preference.
//
// To add a kind: add one entry here and handle its id where a run starts
// (backend/sessions/runStart.ts). The page draws a switch while the list has
// one kind besides "off", and a picker once it has more.

import type { ValidationKind } from "../../shared/api.ts";

export const VALIDATION_OFF = "off";
// Today's check (shared/harness/answerCheck.ts): one read-only second look,
// at most one correction.
export const SINGLE_CHECK = "singleCheck";
// What a new settings file starts with, and what an id this version doesn't
// know reads as.
export const DEFAULT_VALIDATION = SINGLE_CHECK;

export const VALIDATION_KINDS: readonly ValidationKind[] = [
  {
    id: VALIDATION_OFF,
    label: "Off",
    description: "Chat replies go out as the model wrote them, with no second look.",
  },
  {
    id: SINGLE_CHECK,
    label: "Single check",
    description:
      "Dynamic check: a model rereads each chat reply against the question and what was read, and asks for one correction when it finds a problem.",
  },
];

export const isValidationKind = (id: unknown): id is string =>
  typeof id === "string" && VALIDATION_KINDS.some((k) => k.id === id);

// The kind a saved settings file means. A saved id from the list wins. With
// none saved, an older file's `checkChatAnswers` decides: false means off,
// anything else the default. An id that isn't in the list (from a newer
// version, or a typo) reads as the default.
export function resolveValidation(saved: { answerValidation?: unknown; checkChatAnswers?: unknown } | undefined): string {
  const id = saved?.answerValidation;
  if (id === undefined) return saved?.checkChatAnswers === false ? VALIDATION_OFF : DEFAULT_VALIDATION;
  return isValidationKind(id) ? id : DEFAULT_VALIDATION;
}

// What a run is told about the chosen kind (the run's `checkAnswers` and
// `answerCheckKind`). Each id is handled by name: "off" runs no check, and
// "singleCheck" runs today's check and records its id. A new kind adds its
// own case here.
export function answerValidationEnv(preferences: { answerValidation?: unknown; checkChatAnswers?: unknown }): { checkAnswers?: boolean; answerCheckKind?: string } {
  const kind = resolveValidation(preferences);
  switch (kind) {
    case VALIDATION_OFF:
      return { checkAnswers: false };
    case SINGLE_CHECK:
      return { checkAnswers: true, answerCheckKind: SINGLE_CHECK };
    default:
      // Not reachable: resolveValidation only returns ids from the list.
      return { checkAnswers: false };
  }
}
