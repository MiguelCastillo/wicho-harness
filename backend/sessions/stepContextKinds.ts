// The plan-step context choices the server offers (Settings → Agent, "Plan
// step context"): how a plan step keeps its requests under the model's window.
// "trim" cuts old tool results and thinking back to notes; "compact" has a
// model summarise the step's history in place when it gets long (see
// shared/harness/compact.ts). The server owns this list and sends it with the
// preferences answer; the page only draws it. The chosen id is saved in the
// `stepContext` preference and read once when a run starts
// (backend/sessions/runStart.ts), so a running plan keeps its value.
//
// To add a choice: add its id to StepContext (shared/types/session.ts), one
// entry here, and handle it where a step's request is built.

import type { StepContextKind } from "../../shared/api.ts";
import type { StepContext } from "../../shared/types/index.ts";

// What a new settings file starts with, and what an unknown saved value (or a
// file without the key) reads as.
export const DEFAULT_STEP_CONTEXT: StepContext = "trim";

export const STEP_CONTEXT_KINDS: readonly StepContextKind[] = [
  {
    id: "trim",
    label: "Trim old tool results and thinking (default)",
    description: "Old tool results and thinking in a step are cut back to short notes once the request nears the model's window.",
  },
  {
    id: "compact",
    label: "Summarize the step when it gets long",
    description: "When a step's request nears the model's window, a model summarizes the step so far and the step carries on from that summary.",
  },
];

export const isStepContext = (v: unknown): v is StepContext =>
  typeof v === "string" && STEP_CONTEXT_KINDS.some((k) => k.id === v);
