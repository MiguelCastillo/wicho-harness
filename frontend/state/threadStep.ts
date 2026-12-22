import { runningStep, type RunningStep } from "../../shared/harness/index";
import type { RunnerView } from "./runView";

// The step a thread's note shows after a view of the thread's run arrives, given
// the step it showed before (none if it showed none).
// - A stopped run shows no step.
// - A view with no session (the run's own stream hasn't sent it yet) leaves
//   things as they were: nothing is guessed, and nothing known is taken away.
// - Otherwise the step comes from the session's plan (see runningStep).
// The same step comes back as the very same object, so a state update that
// takes it doesn't redraw the page for each streamed piece of the thread's reply.
export function threadStepAfter(old: RunningStep | undefined, view: Pick<RunnerView, "status" | "session">): RunningStep | undefined {
  if (view.status === "stopped") return undefined;
  if (!view.session) return old;
  const step = runningStep(view.session.plan) ?? undefined;
  if (old && step && old.number === step.number && old.total === step.total && old.text === step.text) return old;
  return step;
}
