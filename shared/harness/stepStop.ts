// How a plan step stopped, saved on the step (PlanStep.stopped) so a later
// Continue can tell the model why it is picked up. The kinds are a named
// list: a new kind is a new entry here and in StepStop (shared/types), and
// every reader goes through readStepStop, which reads a kind it doesn't know
// (or one with its details missing) as none. A step with no stop recorded
// (older chats) reads as none too.

import type { ChatMessage, StepStop } from "../types/index.ts";
import { isWindowFull } from "./helpers.ts";

export const STEP_STOP_KINDS = ["reasoningEnded", "modelError", "windowFull", "appRestarted", "userStopped", "checkCommand", "checkMissing", "noResult"] as const satisfies readonly StepStop["kind"][];

const text = (v: unknown): v is string => typeof v === "string";

// The step's recorded stop, or null when there is none or it can't be read.
export function readStepStop(step: { stopped?: unknown } | null | undefined): StepStop | null {
  const s = step?.stopped as Record<string, unknown> | undefined;
  if (!s || typeof s !== "object" || !(STEP_STOP_KINDS as readonly unknown[]).includes(s.kind)) return null;
  switch (s.kind as StepStop["kind"]) {
    case "reasoningEnded":
    case "windowFull":
    case "appRestarted":
    case "userStopped":
    case "noResult":
      return { kind: s.kind as "reasoningEnded" | "windowFull" | "appRestarted" | "userStopped" | "noResult" };
    case "modelError":
      return text(s.message) ? { kind: "modelError", message: s.message } : null;
    case "checkCommand":
      return text(s.command) && text(s.output) ? { kind: "checkCommand", command: s.command, output: s.output } : null;
    case "checkMissing":
      return text(s.missing) ? { kind: "checkMissing", missing: s.missing } : null;
  }
}

// The stop for a step whose reply failed with an error (the reasoning-ended
// one is runPlan's own). The window-full error is its own kind, not a model
// error: nothing went wrong between the app and the model server, the step's
// history just no longer fits the window.
export function stopForError(error: string): StepStop | null {
  return isWindowFull(error) ? { kind: "windowFull" } : { kind: "modelError", message: error };
}

// A step that stopped on a full window and still doesn't fit when picked up
// is summarized first (runTurn's `pickUpFull`). When that summary fails, the
// reply ends with this error, nothing else is sent, and runPlan leaves the
// step stopped with its windowFull stop (never a model error) and this line
// as its note, with why the summary failed.
export const PICK_UP_SUMMARY_FAILED = "The step's history still doesn't fit the model's context window, and its summary failed";
export const pickUpSummaryFailed = (why: string) => `${PICK_UP_SUMMARY_FAILED} (${why}).`;
export const isPickUpSummaryFailed = (error: string | undefined) => !!error?.includes(PICK_UP_SUMMARY_FAILED);

// What the model is told when a stopped step is picked up: the reason for the
// retry and nothing else, no guess at the cause and no instruction. A new kind
// needs its text here (the switch has no default, so the type check asks).
export function stepStopNote(stop: StepStop): string {
  switch (stop.kind) {
    case "reasoningEnded":
      return "Your last attempt ended in a reasoning block, with no tool call and no reply.";
    case "modelError":
      return `Your last attempt was cut off by an error between the app and the model server: ${stop.message}.`;
    case "windowFull":
      return "Your last attempt stopped because it filled the model's context window.";
    case "appRestarted":
      return "Your last attempt was cut off because the app restarted.";
    case "userStopped":
      return "The user stopped your last attempt.";
    case "checkCommand":
      return `\`${stop.command}\` still fails: ${stop.output}.`;
    case "checkMissing":
      return `The check still says this step isn't done: ${stop.missing}.`;
    case "noResult":
      return "Your last attempt ended without reporting whether the step finished.";
  }
}

// The note as the message sent after the step's last kept message. It is the
// app's note, not something the user wrote and not the start of a new reply
// (retryNote), and goes in the conversation bucket like any user message.
// runPlan sends it as a reply's message with the same marks (reply's
// `retryNote`), so the turn loop writes this same message.
export function stepStopMessage(stop: StepStop, planStep: string): ChatMessage {
  return { role: "user", content: stepStopNote(stop), retryNote: true, planStep };
}

// The step stopped partway: failed, or back to pending with a note or a
// recorded stop (readable or not). Continue picks such a step up and never
// starts it over; only Rerun step does (it sends the step back to pending with
// neither). A pending step with neither (never run, rerun, or answered) and a
// waiting one are not stopped. The plan card's list reads the same rule.
export function isStoppedStep(step: { status: string; note?: string; stopped?: unknown }): boolean {
  return step.status === "failed" || (step.status === "pending" && (!!step.note || step.stopped !== undefined));
}

// What a Continue on a stopped step that can't be picked up (pickUpAt is -1)
// ends with. Nothing is sent and the step is left as it was: inside a plan
// step, Continue never starts a step over.
export const cantPickUp = (n: number) =>
  `Error: step ${n} can't be continued where it stopped, because none of its work was kept. Use Rerun step ${n} to start it over.`;

// Where a stopped step is picked up: the index in `messages` of the step's
// latest "Do step N" message (marked `opensStep`), whose history is sent again
// with the stop's note after it. -1 when it can't be: the step has no stop
// that can be read, its start isn't marked (chats saved before the mark), or
// nothing of its work is kept after that message (no reply round or tool
// result that is sent), since then picking up would send what Rerun step does.
export function pickUpAt(messages: ChatMessage[], step: { id: string; stopped?: unknown }): number {
  if (!readStepStop(step)) return -1;
  let at = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].opensStep && messages[i].planStep === step.id) {
      at = i;
      break;
    }
  }
  if (at < 0) return -1;
  const kept = messages.slice(at + 1).some((m) => m.planStep === step.id && m.role !== "user" && !m.cutOff && !m.endedEmpty);
  return kept ? at : -1;
}
