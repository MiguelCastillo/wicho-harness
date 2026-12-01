// The verification kinds the server offers (Settings → Agent,
// "Verification loop"): how the agent verifies its own main-chat replies. A
// dynamic kind asks a model to review the reply (today's singleCheck); a
// static kind would run checks such as tests or a build. The server
// owns this list and sends it with the preferences answer; the page only draws
// it. The chosen kind is saved by id in the `answerVerification` preference.
//
// To add a kind: add one entry here and handle its id where a run starts
// (backend/sessions/runStart.ts). The page draws a switch while the list has
// one kind besides "off", and a picker once it has more.

import type { VerificationKind } from "../../shared/api.ts";

export const VERIFICATION_OFF = "off";
// Today's verification (shared/harness/verification.ts): one read-only run on
// the reply, at most one verification correction.
export const SINGLE_CHECK = "singleCheck";
// What a new settings file starts with, and what an id this version doesn't
// know reads as.
export const DEFAULT_VERIFICATION = SINGLE_CHECK;

export const VERIFICATION_KINDS: readonly VerificationKind[] = [
  {
    id: VERIFICATION_OFF,
    label: "Off",
    description: "Chat replies go out as the model wrote them, with no verification.",
  },
  {
    id: SINGLE_CHECK,
    label: "Single check",
    description:
      "Dynamic check: a model rereads each chat reply against the question and what was read, and asks for one correction when it finds a problem.",
  },
];

export const isVerificationKind = (id: unknown): id is string =>
  typeof id === "string" && VERIFICATION_KINDS.some((k) => k.id === id);

// The kind a saved settings file means. A saved id wins: `answerVerification`,
// or else an older file's `answerValidation` (the same preference under its
// earlier name). With neither saved, an even older file's `checkChatAnswers`
// decides: false means off, anything else the default. An id that isn't in the
// list (from a newer version, or a typo) reads as the default.
export function resolveVerification(
  saved: { answerVerification?: unknown; answerValidation?: unknown; checkChatAnswers?: unknown } | undefined,
): string {
  const id = saved?.answerVerification !== undefined ? saved.answerVerification : saved?.answerValidation;
  if (id === undefined) return saved?.checkChatAnswers === false ? VERIFICATION_OFF : DEFAULT_VERIFICATION;
  return isVerificationKind(id) ? id : DEFAULT_VERIFICATION;
}

// What a run is told about the chosen kind (the run's `verifyAnswers` and
// `verificationKind`). Each id is handled by name: "off" runs no verification,
// and "singleCheck" runs today's verification and records its id. A new kind adds its
// own case here.
export function answerVerificationEnv(preferences: { answerVerification?: unknown; answerValidation?: unknown; checkChatAnswers?: unknown }): { verifyAnswers?: boolean; verificationKind?: string } {
  const kind = resolveVerification(preferences);
  switch (kind) {
    case VERIFICATION_OFF:
      return { verifyAnswers: false };
    case SINGLE_CHECK:
      return { verifyAnswers: true, verificationKind: SINGLE_CHECK };
    default:
      // Not reachable: resolveVerification only returns ids from the list.
      return { verifyAnswers: false };
  }
}
