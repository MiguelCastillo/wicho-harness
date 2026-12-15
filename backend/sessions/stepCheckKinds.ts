// The step check kinds the server offers (Settings → Agent, next to
// "Verification loop"): how a plan step is checked once its reply ends. The
// model check asks a model whether the step did its work (it answers DONE or
// MISSING:; see reviewStep in shared/harness/plan.ts). With "off" a step
// counts as done when its reply ends without an error (one that wrote and
// changed nothing is asked once, then fails: stepDidNothing); the folder's check
// command still runs and still fails a step. The server owns this list and
// sends it with the preferences answer; the page only draws it. The chosen
// kind is saved by id in the `stepCheck` preference.
//
// To add a kind: add one entry here and handle its id where a run starts
// (backend/sessions/runStart.ts). The page draws a switch while the list has
// one kind besides "off", and a picker once it has more.

import type { StepCheckKind } from "../../shared/api.ts";

export const STEP_CHECK_OFF = "off";
// Today's step check: one model call after each step, answering DONE or
// MISSING:, with the dispute follow-up and recovery rounds a MISSING: leads to.
export const MODEL_CHECK = "modelCheck";
// What a new settings file starts with, and what an id this version doesn't
// know (or a file without the key) reads as.
export const DEFAULT_STEP_CHECK = MODEL_CHECK;

export const STEP_CHECK_KINDS: readonly StepCheckKind[] = [
  {
    id: STEP_CHECK_OFF,
    label: "Off",
    description:
      "No model checks the replies. A plan step is done when its reply ends without an error, unless the reply wrote nothing and changed nothing. The folder's check command still runs.",
  },
  {
    id: MODEL_CHECK,
    label: "Model check",
    description:
      "When a model's reply in a plan step ends, a second model checks that reply against the step and the files, and says whether the step is done or what is missing. If something is missing, the step gets more replies to fix it.",
  },
];

export const isStepCheckKind = (id: unknown): id is string =>
  typeof id === "string" && STEP_CHECK_KINDS.some((k) => k.id === id);

// The kind a saved settings file means. A missing key, or an id that isn't in
// the list (from a newer version, or a typo), reads as the default: the check
// stays on unless the user turned it off.
export function resolveStepCheck(saved: { stepCheck?: unknown } | undefined): string {
  const id = saved?.stepCheck;
  return isStepCheckKind(id) ? id : DEFAULT_STEP_CHECK;
}

// What a run is told about the chosen kind (the run's `checkSteps`). Each id is
// handled by name: "off" skips the check, "modelCheck" runs it. A new kind adds
// its own case here.
export function stepCheckEnv(preferences: { stepCheck?: unknown }): { checkSteps: boolean } {
  const kind = resolveStepCheck(preferences);
  switch (kind) {
    case STEP_CHECK_OFF:
      return { checkSteps: false };
    case MODEL_CHECK:
      return { checkSteps: true };
    default:
      // Not reachable: resolveStepCheck only returns ids from the list.
      return { checkSteps: true };
  }
}
