// Plan step reports: what a chat message after a finished plan sends in place
// of the plan's steps. Each step ran with a fresh context (see runPlan), and
// its history (the "Do step" prompt, every tool call and result) is no use to
// the chat's next reply, yet sent whole it can pass the model's context. So a
// request sends one short report per step instead: its number, its line, how
// it ended, its note and its last words.
//
// A request-time view only: the saved chat is never changed (the app never
// cuts a chat's history by itself), only what one request carries.
//
// - stepReports: the reports for the session's plans. Past plans (moved aside
//   when a new plan was written) come first, oldest first: every step whose
//   messages are in the history, whatever its status. Then the current plan,
//   only once it just finished (justFinishedPlan); while it runs or waits its
//   steps go whole.
// - withStepReports: the messages with each run of those steps' messages
//   replaced by one user message listing the steps' reports, and which tool
//   results went with them, so a result cut counted on the full history can
//   be moved to the same results.
import type { ChatMessage, PlanStep } from "../types/index.ts";
import { stepLine } from "./plan.ts";
import { finalMessage } from "./planThread.ts";
import { justFinishedPlan } from "./toolResults.ts";

// One step's report, keyed by the step's id (the id its messages carry).
export interface StepReport {
  stepId: string;
  text: string;
}

export const STEP_REPORTS_INTRO = "These plan steps ran earlier; their full history is not shown here:";

// A plan moved aside when a new one was written (PastPlan's shape, as much as
// a report needs).
export interface ReportedPastPlan {
  steps: PlanStep[];
  summary?: string | null;
}

// The reports, in order: each past plan's steps that have messages in the
// history (oldest plan first, plan order within it), then the current plan's
// steps in plan order, or none of those when it hasn't just finished. Whole:
// no step's text or last words are cut.
export function stepReports(messages: ChatMessage[], steps: PlanStep[] | null | undefined, pastPlans: ReportedPastPlan[] = []): StepReport[] {
  const past = pastPlans.flatMap((plan) => {
    const summary = plan.summary?.trim();
    const head = summary ? `Earlier plan ("${summary}"), step` : "Earlier plan, step";
    return (plan.steps ?? []).flatMap((step, i) =>
      messages.some((m) => m.planStep === step.id) ? [report(messages, step, `${head} ${i + 1}`)] : [],
    );
  });
  if (!steps || !justFinishedPlan(messages, steps)) return past;
  return [...past, ...steps.map((step, i) => report(messages, step, `Step ${i + 1}`))];
}

// One step's report: "<label> (<status>): <line>", then its note and last words.
function report(messages: ChatMessage[], step: PlanStep, label: string): StepReport {
  const lines = [`${label} (${step.status}): ${stepLine(step)}`];
  if (step.note?.trim()) lines.push(`Note: ${step.note.trim()}`);
  const last = finalMessage(messages.filter((m) => m.planStep === step.id));
  if (last) lines.push(`Last words: ${last}`);
  return { stepId: step.id, text: lines.join("\n") };
}

type Message = { role: string; content: string; planStep?: string };

// `messages` with each contiguous run of the reported steps' messages replaced
// by one user message listing the reports of the steps in that run (a step
// split by an aside is listed once, in its first run; a later run with nothing
// new is just left out). Other messages stay, in order. `removedResults` holds
// the positions, among all tool results of `messages` (0 = the oldest), of the
// tool results that went. The input is not changed.
export function withStepReports<M extends Message>(messages: M[], reports: StepReport[]): { messages: M[]; removedResults: number[] } {
  if (!reports.length) return { messages, removedResults: [] };
  const byId = new Map(reports.map((r) => [r.stepId, r]));
  const out: M[] = [];
  const removedResults: number[] = [];
  const listed = new Set<string>();
  let result = 0;
  let run: string[] | null = null;
  const closeRun = () => {
    if (run?.length) out.push({ role: "user", content: [STEP_REPORTS_INTRO, ...run.map((id) => byId.get(id)!.text)].join("\n\n") } as M);
    run = null;
  };
  for (const m of messages) {
    const isResult = m.role === "tool";
    if (m.planStep && byId.has(m.planStep)) {
      run ??= [];
      if (!listed.has(m.planStep)) {
        listed.add(m.planStep);
        run.push(m.planStep);
      }
      if (isResult) removedResults.push(result);
    } else {
      closeRun();
      out.push(m);
    }
    if (isResult) result++;
  }
  closeRun();
  return { messages: out, removedResults };
}
