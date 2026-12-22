// Plans: the steps of a task, from the model's create_plan calls. Small models
// say they're done when they aren't, so chat runs a plan one step per turn and
// checks each step with reviewStep before ticking it off.

import type { Host } from "./host.ts";
import type { Api, ModelOptions, Kind, ChatMessage, PlanStep, ToolCall } from "../types/index.ts";
import { workPolicy } from "./workPolicy.ts";

// With Plan on, a new message gets PLANNING_NOTE (the note and the plan's
// anchor); it is an ordinary reply, so it thinks like any other when Think is on. The model has every tool and decides by size: simple work is
// done in the chat, where writes and commands reach the normal approval prompt,
// and involved work becomes a plan. Nothing is refused for being a write.
// The note goes with the message, as its `note`: a different tool list or
// system prompt made llama.cpp reprocess the whole chat.

// A note: an instruction for one turn, sent after the message's text (see
// docs/guide.md, "What the model is told"). A question comes first: led by "only
// plan", the model opened its answers to questions with "This is a question,
// not a file change request", replying to a note the user never sees.
// The size rule is not repeated here: it lives in the persona (Builder.md), in
// the system prompt. Only custom policy text, if any is passed, follows the
// question line.
const QUESTION_LINE = "If this message is a question or otherwise doesn't change files, just answer it, and don't mention plans.";
export function planningNote(customPolicy?: string): string {
  const custom = customPolicy?.trim();
  return custom ? `${QUESTION_LINE} ${workPolicy(custom)}` : QUESTION_LINE;
}
export const PLANNING_NOTE = planningNote();

// The plan from an create_plan call's arguments, merged with the plan so far.
// Only chat's check ticks a step off, so a step keeps its id, status and note
// only if it's the same step as before, by text, and otherwise starts pending.
// Not by position: a step that dropped the finished steps from the plan once
// gave their "done" to the steps that took their places. It is never called
// for a plan that is running: that plan is frozen and the call is refused
// before it gets here. See docs/guide.md, "How plans work".
//
// Each step's summary comes from the call. A step that arrives without one (a
// string step, or a model that left it out) keeps the summary it had.
export function planFromCall(host: Pick<Host, "newId">, args: string, old: PlanStep[]): PlanStep[] | null {
  try {
    const steps = JSON.parse(args).steps;
    if (!Array.isArray(steps)) return null;
    const items = steps.map((s: any) => ({
      text: String(typeof s === "string" ? s : s.text).trim(),
      summary: typeof s?.summary === "string" && s.summary.trim() ? s.summary.trim() : undefined,
    }));
    return items.map(({ text, summary }) => {
      const same = old.find((o) => o.text === text);
      // The summary key is left out when there is none, so old plans stay as they were.
      const withSummary = (step: PlanStep): PlanStep => {
        const { summary: kept, ...rest } = step;
        const s = summary ?? kept;
        return s ? { ...rest, summary: s } : rest;
      };
      if (same) return withSummary({ ...same, text });
      return withSummary({ id: host.newId(), text, status: "pending" });
    });
  } catch {
    return null;
  }
}

// The line that stands for a step in the plan: its summary, or for a plan from
// before summaries its whole text with the whitespace tidied. Never cut.
export function stepLine(step: { text: string; summary?: string | null }): string {
  const summary = step.summary?.trim();
  if (summary) return summary;
  return step.text.replace(/\s+/g, " ").trim();
}

// The step a plan is on now, numbered: its position (1-based), the plan's
// length, and its tidied line (stepLine). The step marked running, else the
// first not-done step, else null (no plan, no steps, or all done). Used to show
// what a running thread is doing while its run goes (the thread note in the
// chat). A plan with nothing running shows its first unfinished step; there is
// never a guess when the plan is unknown.
export type RunningStep = { number: number; total: number; text: string };
export function runningStep(plan: readonly PlanStep[] | undefined | null): RunningStep | null {
  if (!plan || plan.length === 0) return null;
  const running = plan.findIndex((s) => s.status === "running");
  const i = running >= 0 ? running : plan.findIndex((s) => s.status !== "done");
  return i < 0 ? null : { number: i + 1, total: plan.length, text: stepLine(plan[i]) };
}

// Whether a step offers "The check is wrong: mark it done": a step the check
// rejected, whether the dispute flow left it disputed or failed. The check is
// a model and can be wrong either way, so the user can override both.
export function canMarkDone(status: PlanStep["status"]): boolean {
  return status === "disputed" || status === "failed";
}

// The plan's summary from an create_plan call's arguments, alongside extractContext.
export function extractPlanSummary(args: string): string | null {
  try {
    const val = JSON.parse(args).summary;
    if (typeof val !== "string") return null;
    const trimmed = val.trim();
    return trimmed ? trimmed : null;
  } catch {
    return null;
  }
}

// The context from an create_plan call's arguments, alongside planFromCall.
export function extractContext(args: string): string | null {
  try {
    const parsed = JSON.parse(args);
    const val = parsed.context;
    if (typeof val !== "string") return null;
    const trimmed = val.trim();
    return trimmed ? trimmed : null;
  } catch {
    return null;
  }
}

// The tool a plan's steps are written with, offered only in the steps turn of
// a create_plan call (onlyIn "planSteps" on the server's spec), never in chat
// or a step's replies. create_plan itself carries no steps: inside its call
// the app asks for the handoff summary first, then for the steps with that
// summary in view, answered with this tool's fields (the goal, the steps and
// the plan writer's notes). Step models follow a step's text over the
// context, so the steps have to be written after the summary exists.
export const PLAN_STEPS_TOOL = "write_plan_steps";

// How long things should be: the guideline the answer tool's description
// gives the model. The model writes every character, and the user can't
// shorten a step, so going over is not a reason to lose the plan: it is
// saved, the model is told, and the server log gets one line so we can see
// how often it happens and by how much. Small models that write essays are
// the reason the guideline exists: a long step is harder to check in one turn.
export const MAX_PLAN_STEPS = 12;
export const MAX_STEP_CHARS = 600;
export const MAX_STEP_SUMMARY_CHARS = 80;
export const MAX_PLAN_SUMMARY_CHARS = 200;
// Past these the call is refused instead: that is not a long step but a
// runaway (or text in the wrong field), and the model can fix it with one more call.
export const REFUSE_STEP_CHARS = 3000;
export const REFUSE_STEP_SUMMARY_CHARS = 400;
export const REFUSE_PLAN_SUMMARY_CHARS = 1000;

// A field that went over its guideline: where, how long, and the guideline.
// Plain numbers only, so it can be logged without the words.
export interface PlanOver {
  step?: number;
  field: "text" | "summary" | "planSummary";
  chars: number;
  limit: number;
}

// The steps turn's answer, read from the answer tool's arguments.
export interface PlanStepsAnswer {
  // The goal: one plain sentence, shown on the card and titling the thread.
  summary: string;
  steps: { summary: string; text: string }[];
  // The plan writer's notes, stored under the handoff summary; null when none.
  context: string | null;
  // Fields over their guideline (saved anyway; the model is told).
  over: PlanOver[];
}

// A steps answer's arguments, read here once for the server tool (which
// answers the model) and the harness alike. Unknown fields are ignored. An
// error says what to fix, for the model to call again; `over` is set only
// when the refusal is for length (a runaway), so it can be logged as refused.
export function readPlanSteps(args: unknown): { plan: PlanStepsAnswer } | { error: string; over?: PlanOver[]; steps?: number } {
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  const raw = Array.isArray(a.steps) ? a.steps : null;
  if (!raw?.length) return { error: "steps must be a non-empty list" };
  if (raw.length > MAX_PLAN_STEPS) return { error: `at most ${MAX_PLAN_STEPS} steps; merge some` };
  const over: PlanOver[] = [];
  let refusal: string | undefined;
  const steps: { summary: string; text: string }[] = [];
  for (const [i, s] of raw.entries()) {
    const n = i + 1;
    const text = typeof s === "string" ? s : (s as any)?.text;
    if (typeof text !== "string" || !text.trim()) {
      return { error: `step ${n} has no text; give each step {summary, text}, where text is the instruction` };
    }
    if (text.length > MAX_STEP_CHARS) over.push({ step: n, field: "text", chars: text.length, limit: MAX_STEP_CHARS });
    if (text.length > REFUSE_STEP_CHARS) {
      refusal ??= `step ${n} text is ${text.length} characters, far over the ${MAX_STEP_CHARS} guideline; split it into several steps`;
    }
    const summary = typeof s === "string" ? undefined : (s as any)?.summary;
    if (typeof summary !== "string" || !summary.trim()) {
      return { error: `step ${n} has no summary; add a short imperative to-do line, e.g. "Make a stuck step retry twice"` };
    }
    if (summary.length > MAX_STEP_SUMMARY_CHARS) over.push({ step: n, field: "summary", chars: summary.length, limit: MAX_STEP_SUMMARY_CHARS });
    if (summary.length > REFUSE_STEP_SUMMARY_CHARS) {
      refusal ??= `step ${n} summary is ${summary.length} characters; make it a short to-do line of about 8 words and move detail into text`;
    }
    steps.push({ summary: summary.trim(), text: text.trim() });
  }
  // The goal is shown on the plan card and titles the thread (steps are not
  // told it), so a plan without one is not saved.
  const goal = a.summary;
  if (typeof goal !== "string" || !goal.trim()) {
    return {
      error:
        "the plan has no goal; add a plan-level `summary`: write one plain sentence saying what will be different " +
        `for the user once the plan is done, then call ${PLAN_STEPS_TOOL} again`,
    };
  }
  if (goal.length > MAX_PLAN_SUMMARY_CHARS) over.push({ field: "planSummary", chars: goal.length, limit: MAX_PLAN_SUMMARY_CHARS });
  if (goal.length > REFUSE_PLAN_SUMMARY_CHARS) refusal ??= `plan summary is ${goal.length} characters; use one short sentence`;
  if (refusal) return { error: refusal, over, steps: steps.length };
  const context = typeof a.context === "string" && a.context.trim() ? a.context.trim() : null;
  return { plan: { summary: goal.trim(), steps, context, over } };
}

// What the model is told about fields over their guideline, said to it and
// not the user: what to do better next time. "" when nothing was over.
export function planOverNote(over: PlanOver[]): string {
  if (!over.length) return "";
  const each = over
    .map((o) => `${o.step ? `step ${o.step} ` : "plan "}${o.field === "planSummary" ? "summary" : o.field} ${o.chars} characters (guideline ${o.limit})`)
    .join("; ");
  return `Longer than the guideline (shorter is easier to check): ${each}.`;
}

// Added to the last step: its reply is the result, kept short, with a follow-up only when needed.
export const LAST_STEP_NOTE =
  "This is the last step, so your reply is the plan's result. Say in one or two plain sentences whether it all worked. " +
  "Mention paths, branches or commands only if the user needs them next. " +
  'End with a line starting "Follow-up:" only if something must happen after ' +
  "(for example restart the server, commit, answer a question); otherwise leave it out.";

// Added to every step: notes never end a step, and they wait for the plan's end.
export const STEP_NOTES_NOTE =
  "Ideas, action items and todos are kept until the plan ends. Always finish the step with a text reply saying what was done: " +
  "a short result of 3-4 plain lines naming the paths, decisions and test outcome the next step needs, " +
  "without restating details it doesn't need.";

// Added to every step: a step says how it ended with the step result tool
// (STEP_RESULT_TOOL), finished or blocked with a question, never in words:
// a step that wrote "I stopped to ask" was counted done. A step can't change
// the plan, so one it can't do reports itself blocked. The only place a step
// is told this: the step framing (content/prompts/plan/step-framing.md)
// leaves it out, so the rule sits next to the task and is never said twice.
export const STEP_RESULT_TOOL = "report_step_result";
export const STEP_STUCK_NOTE =
  `When the step's work is finished and checked, call ${STEP_RESULT_TOOL} with finished: true, on its own with no other ` +
  "tool call beside it, then write your closing reply. If you can't do this step as written, or it needs the user's " +
  `choice, call ${STEP_RESULT_TOOL} with finished: false and question: one short sentence for the user, with the ` +
  "options; change nothing more, and end your reply saying why. The plan is not yours to change.";

// The message that runs step i: just that step, with the plan for context.
// Steps start with a fresh context (see runPlan), so the prompt carries what
// a step needs from before it: the context (background the model should
// remember), and the files earlier steps changed, to read before building on
// them (step 7 has to use the fields step 1 added). A step is never sent the
// plan's goal or the user's last message: a plan-wide task line lets a step
// drift to the whole job instead of doing its own step.
//
// `results` (step number from 1 to that step's closing reply) is passed only
// for a fresh step. The plan then shows the steps before this one, ticked,
// each with its result, and this step unticked by its title; later steps are
// left out and the full text of this step comes once, in the last line. Without
// `results` the list holds every step with its whole text.
//
// The context is the same for every step, so it comes first:
// llama.cpp reuses a cached prompt only up to its first change. The plan's
// checkmarks, the files changed and which step to do differ, so they follow.
export function stepPrompt(
  steps: PlanStep[],
  i: number,
  changed: string[] = [],
  context?: string | null,
  results?: Map<number, string>,
): string {
  const title = (s: PlanStep) => s.summary?.trim() || s.text.trim().split("\n")[0];
  const list = results
    ? steps
        .slice(0, i + 1)
        .map((s, j) => {
          if (j === i) return `[ ] ${j + 1}. ${title(s)}`;
          const result = (results.get(j + 1) ?? "(no reply)").replace(/\n/g, "\n   ");
          return `[x] ${j + 1}. ${title(s)}\n   Result: ${result}`;
        })
        .join("\n")
    : steps.map((s, j) => `${s.status === "done" ? "[x]" : "[ ]"} ${j + 1}. ${s.text}`).join("\n");
  const parts: string[] = [];
  if (context) parts.push(`What the steps need from the conversation:\n${context}`);
  parts.push(`${results ? "The plan so far" : "The plan"}:\n${list}`);
  if (changed.length) parts.push(`Files earlier steps changed; read what this step builds on:\n${changed.join("\n")}`);
  // A step the model asked about (status waiting) reruns with a fresh context,
  // so the question and the user's answer have to come with it.
  const { asked, answer } = steps[i];
  if (answer) {
    if (asked) parts.push(`You asked: ${asked}`);
    parts.push(`The user answered your question: ${answer}`);
  }
  parts.push(STEP_NOTES_NOTE);
  parts.push(STEP_STUCK_NOTE);
  parts.push(`Do step ${i + 1} of ${steps.length}: ${steps[i].text}`);
  // The last step's reply is the plan's result: the card shows it under the
  // checkmarks. It ends with what is left to do, so nobody has to dig for it.
  if (i === steps.length - 1) parts.push(LAST_STEP_NOTE);
  return parts.join("\n\n");
}

// Room for a new file of a few hundred lines: a step that writes one is judged
// on all of it, and a clipped file can't be checked at all.
const MAX_CHANGE_CHARS = 12000;
const MAX_CHANGES_CHARS = 24000;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n… (cut)` : s);

// Tool calls that change something: a file write or edit, or a command.
const CHANGING_TOOLS = ["write_file", "edit_file", "run_command"];

// What a step changed, from its write and command calls and their results.
// An approved change uses the diff the user saw: its surrounding lines show
// what an edit left alone, like an old line next to the new one.
function changesIn(messages: ChatMessage[]): string {
  const results = new Map(messages.filter((m) => m.role === "tool").map((m) => [m.toolCallId!, m]));
  const parts: string[] = [];
  for (const m of messages) {
    for (const c of m.toolCalls ?? []) {
      if (!CHANGING_TOOLS.includes(c.name)) continue;
      let a: any = {};
      try {
        a = JSON.parse(c.arguments);
      } catch {
        // Its result says the arguments were bad.
      }
      const result = results.get(c.id);
      const body = result?.diff
        ? `${c.name} ${a.path}\n${result.diff}`
        : c.name === "edit_file"
          ? `edit_file ${a.path}\nreplaced:\n${a.old_text}\nwith:\n${a.new_text}`
          : c.name === "write_file"
            ? `write_file ${a.path}\n${a.content}`
            : `run_command ${a.command}`;
      parts.push(clip(`${body}\nresult: ${result?.content ?? "(none)"}`, MAX_CHANGE_CHARS));
    }
  }
  return clip(parts.join("\n\n"), MAX_CHANGES_CHARS);
}

// The files a step wrote or edited, each once.
export function filesChanged(messages: ChatMessage[]): string[] {
  const ok = new Set(
    messages.filter((m) => m.role === "tool" && !m.content.startsWith("Error:")).map((m) => m.toolCallId!),
  );
  const paths = messages.flatMap((m) =>
    (m.toolCalls ?? []).flatMap((c) => {
      if (!["write_file", "edit_file"].includes(c.name) || !ok.has(c.id)) return [];
      try {
        return [String(JSON.parse(c.arguments).path)];
      } catch {
        return [];
      }
    }),
  );
  return [...new Set(paths)];
}

// A file as the check reads it: its text now, or why it couldn't be read.
// `cut`: read_file stopped short, so it's too big however much room there is.
export type WholeFile = { path: string; text: string; cut?: boolean } | { path: string; error: string };

// The check judges the code as it is now, not just the diffs. Diff hunks hide
// the lines around a change (a parameter looked undefined because its
// signature wasn't in the hunk), and a rerun's changes are only its fixes, so
// what an earlier attempt wrote looked missing.
// It reads with tools, like the model it checks: read_file, grep and the
// rest of the read-only disk tools. Files that fit go in its first message,
// the step's own first, then files other steps changed; the rest are listed
// for it to read. Before, files that didn't fit stopped the step: every step
// of a refactor touching Chat.tsx (~25k tokens) couldn't be checked, even
// when it only changed the imports. Nothing language-specific: the check
// decides what to read, the way a stronger model would.
// Room for files in the first message: a quarter of the model's context, at
// about 4 characters a token; the rest is for its reads and its answer.
export const checkRoom = (contextSize?: number) => Math.floor((contextSize ?? 32000) / 4) * 4;
const chars = (f: WholeFile) => ("text" in f ? f.text.length : 0);
export const CHECK_TOOLS = new Set(["read_file", "grep", "find_files", "list_directory"]);
// Rounds a check may read in before it must answer; it is offered only its
// answer tool then (STEP_CHECK_TOOL).
const MAX_CHECK_ROUNDS = 8;

// The files the check gets whole (own first, then others, while they fit),
// and the ones it's told to read itself.
function pack(own: WholeFile[], others: WholeFile[], room: number) {
  const shown: WholeFile[] = [];
  const left: string[] = [];
  let used = 0;
  for (const f of [...own, ...others]) {
    if ("text" in f && !f.cut && used + chars(f) <= room) {
      shown.push(f);
      used += chars(f);
    } else left.push(f.path);
  }
  return { shown, left };
}

export const REVIEW_PROMPT =
  "You check whether one step of a coding task was really done. You get the step, the changes made " +
  "during it, the reply that claims it's done, and the files it changed: some as they are now, the rest " +
  "for you to read. Read what you need with the tools (read_file takes start_line and max_lines) before " +
  "you judge. Judge only this step, from the code: code that's there counts, even if an earlier attempt " +
  "wrote it, and a claim the code doesn't back up doesn't. When you're done reading, answer by calling " +
  "report_step_check once, on its own with no other tool call beside it: done is true if the step is " +
  "done and false if not; when done is false, missing is one short plain sentence saying what is not " +
  "done, no more than about 20 words; reason is one short sentence on why. Keep missing short: it is " +
  "shown as you write it. Only the call counts: words in your text decide nothing. A step that only " +
  "needed reading or checking is done if the reply reports what it found. What the step's commands and " +
  "reads printed is shown too: command output shown there counts as evidence, for example a test run, a " +
  "git listing or a page measurement.";

// Sent as a user message before the check's last round, which offers only
// the answer tool.
export const REVIEW_ANSWER_NOW =
  "You have used all your reads; report_step_check is the only tool now. Call it now, once, on its own: " +
  "done, missing when done is false (what is not done, in about 20 words or fewer), and reason.";

// Sent once when a check round that had to answer has no report_step_check
// call that counts (none, refused, or made beside other calls). Only the
// answer tool is offered after it; a second miss is no answer.
export const REVIEW_ANSWER_MISSING =
  "Your answer has no report_step_check call on its own, and only that call counts. Call it now, once, " +
  "with no other tool call beside it: done, missing when done is false, and reason. It is the only tool now.";

// How much of a step's output the check sees. Every tool call gets one entry:
// its name, a short form of its main argument, and its result's start and end
// (a result often ends with its answer: a test summary, a measurement). The
// same rule for every tool. After the list comes the end of the whole output,
// as before, when the output is long.
const REVIEW_ENTRY_ARG = 100;
const REVIEW_ENTRY_HEAD = 200;
const REVIEW_ENTRY_TAIL = 200;
const MAX_REVIEW_LIST = 12000;
const MAX_REVIEW_OUTPUT = 3000;

// One entry per tool call, in order. The main argument is the call's first
// text argument, whatever the tool. When the entries pass MAX_REVIEW_LIST the
// oldest are left out and the entry says how many.
export function reviewEntries(messages: ChatMessage[]): string {
  const calls = new Map(messages.flatMap((m) => m.toolCalls ?? []).map((c) => [c.id, c]));
  const entries = messages
    .filter((m) => m.role === "tool")
    .map((m) => {
      const c = calls.get(m.toolCallId!);
      let a: any = {};
      try {
        a = JSON.parse(c?.arguments ?? "{}");
      } catch {
        // The result says the arguments were bad.
      }
      const arg = Object.values(a ?? {}).find((v) => typeof v === "string") as string | undefined;
      const what = c ? `${c.name} ${(arg ?? "").replace(/\s+/g, " ").slice(0, REVIEW_ENTRY_ARG)}`.trim() : "tool";
      const text = m.content;
      const body =
        text.length > REVIEW_ENTRY_HEAD + REVIEW_ENTRY_TAIL
          ? `${text.slice(0, REVIEW_ENTRY_HEAD)}\n… (${text.length - REVIEW_ENTRY_HEAD - REVIEW_ENTRY_TAIL} characters cut) …\n${text.slice(-REVIEW_ENTRY_TAIL)}`
          : text;
      return `$ ${what}\n${body}`;
    });
  let kept = entries.length;
  let size = 0;
  while (kept > 0 && size + entries[kept - 1].length + 2 <= MAX_REVIEW_LIST) size += entries[--kept].length + 2;
  const shown = entries.slice(kept);
  if (kept > 0) shown.unshift(`(${kept} earlier calls not listed)`);
  return shown.join("\n\n");
}

// The check's section on what the step's commands and reads printed: "" when
// there is nothing.
function printedSection(messages: ChatMessage[]): string {
  const output = stepOutput(messages);
  if (!output) return "";
  const tail =
    output.length > MAX_REVIEW_OUTPUT
      ? `\n\nThe end of all that output:\n(earlier output cut)\n${output.slice(-MAX_REVIEW_OUTPUT)}`
      : "";
  return `What the step's commands and reads printed:\n${reviewEntries(messages)}${tail}\n\n`;
}

// Asks the model whether the step's changes do what the step says, letting
// it read with the read-only disk tools. `messages` is the step's turn: from
// its "Do step" message on. `own` are the files it changed, `others` the
// files other steps changed, read now (see pack). `tools` are those tools'
// definitions; `read` runs one of their calls and returns its result.
// `answer` is the answer tool's definition (STEP_CHECK_TOOL, from the
// server's step.answerDefinitions.stepCheck); the verdict is its call, alone
// in its round, read with readStepCheck. Words in the text decide nothing:
// no call that counts, after one reminder, is not done.
export async function reviewStep(
  host: Pick<Host, "streamChat">,
  {
    connectorId,
    kind,
    api,
    model,
    options,
    room,
    tools,
    answer,
    read,
  }: {
    connectorId: string;
    kind: Kind;
    api?: Api;
    model: string;
    options?: ModelOptions;
    room: number;
    tools: unknown[];
    answer: unknown[];
    read: (call: ToolCall) => Promise<string>;
  },
  step: string,
  messages: ChatMessage[],
  own: WholeFile[],
  others: WholeFile[],
  signal: AbortSignal,
): Promise<CheckResult> {
  // Without its answer tool the check has no way to say done (an older
  // server, or no tools): unknown is never done.
  if (answer.length === 0) return { done: false, missing: `the check gave no answer: it had no ${STEP_CHECK_TOOL} tool to answer with` };
  const { shown, left } = pack(own, others, room);
  const files =
    shown.map((f) => ("text" in f ? `=== ${f.path}\n${f.text}` : "")).join("\n\n") +
    (left.length ? `\n\nAlso changed, too big to include, so read what you need: ${left.join(", ")}` : "");
  const replyText = [...messages].reverse().find((m) => m.role === "assistant" && m.content.trim())?.content ?? "";
  const history: ChatMessage[] = [
    { role: "system", content: REVIEW_PROMPT },
    {
      role: "user",
      content:
        `Step: ${step}\n\nThe files it changed, as they are now:\n${files || "(none)"}\n\n` +
        `Changes made during this step:\n${changesIn(messages) || "(no file changes)"}\n\n` +
        printedSection(messages) +
        `The reply:\n${clip(replyText, MAX_CHANGE_CHARS) || "(empty)"}`,
    },
  ];
  let text = "";
  let reminded = false;
  for (let round = 0; ; round++) {
    text = "";
    // After the reads run out, or after the reminder, only the answer tool
    // is offered: the round must answer.
    const answerOnly = reminded || round >= MAX_CHECK_ROUNDS;
    if (round === MAX_CHECK_ROUNDS && !reminded) history.push({ role: "user", content: REVIEW_ANSWER_NOW });
    const { toolCalls } = await host.streamChat(
      // The connection decides what the settings mean for a check's rounds.
      {
        connectorId, kind, api, model, options,
        purpose: { kind: "stepCheck", round },
        messages: history,
        tools: answerOnly ? answer : [...tools, ...answer],
      },
      (d) => (text += d.content ?? ""),
      signal,
    );
    const found = checkAnswerIn(toolCalls);
    if (found) return found.done ? { done: true, reason: found.reason } : { done: false, missing: found.missing, reason: found.reason };
    if (toolCalls.length > 0 || text.trim()) history.push({ role: "assistant", content: text, ...(toolCalls.length ? { toolCalls } : {}) });
    for (const call of toolCalls) {
      history.push({ role: "tool", toolCallId: call.id, content: await checkCallResult(call, toolCalls.length, answerOnly, read) });
    }
    // A reading round goes on; a round that had to answer (or wrote only
    // text) and didn't gets the one reminder, then the check ends.
    if (!answerOnly && toolCalls.length > 0) continue;
    if (reminded) break;
    reminded = true;
    history.push({ role: "user", content: REVIEW_ANSWER_MISSING });
  }
  // No call that counts: not done. What it wrote is shown, so a model that
  // wrote a tool call as text can be seen doing it.
  return { done: false, missing: `the check gave no answer: ${clip(text.trim(), 200) || "(empty)"}` };
}

// The check's answer in one round's calls: a STEP_CHECK_TOOL call alone in
// its round whose arguments read cleanly, or null. Beside a read it is not
// taken (the model hadn't seen what it was reading); a refused one was
// answered with what to fix.
function checkAnswerIn(calls: ToolCall[]): StepCheckAnswer | null {
  if (calls.length !== 1 || calls[0].name !== STEP_CHECK_TOOL) return null;
  const read = readStepCheck(parseArgs(calls[0].arguments));
  return "check" in read ? read.check : null;
}

const parseArgs = (s: string): unknown => {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return null;
  }
};

// What a check round's call is answered with when the round had no answer
// that counts: a read runs (while reads are offered), the answer tool says
// what to fix, anything else is refused.
async function checkCallResult(call: ToolCall, inRound: number, answerOnly: boolean, read: (call: ToolCall) => Promise<string>) {
  if (call.name === STEP_CHECK_TOOL) {
    if (inRound > 1) return `Error: ${STEP_CHECK_TOOL} counts only on its own: call it again with no other tool call beside it`;
    const r = readStepCheck(parseArgs(call.arguments));
    return "error" in r ? `Error: ${r.error}` : "Check recorded.";
  }
  if (CHECK_TOOLS.has(call.name) && !answerOnly) return await read(call);
  return `Error: ${call.name} isn't available to the check${answerOnly ? `; call ${STEP_CHECK_TOOL}` : ""}`;
}

// The tool the step check answers with, offered to the check's own model
// call only (onlyIn "stepCheck" on the server's spec), never in chat or a
// step's replies. It replaced DONE / MISSING: words searched for in the
// check's text: a check once wrote DONE, then quoted "isn't done". `done` is
// a fixed field matched directly; `missing` says what the step still needs.
export const STEP_CHECK_TOOL = "report_step_check";
export const MAX_CHECK_MISSING_CHARS = 600;

export interface StepCheckAnswer {
  done: boolean;
  // What the step still needs; only when done is false.
  missing?: string;
  reason: string;
}

// What reviewStep returns: the check call's fields, or not done with why
// there was no answer (then there is no reason).
export interface CheckResult {
  done: boolean;
  missing?: string;
  reason?: string;
}

// The note on a step the check left not done: what is missing, then the
// check call's reason, both as the call gave them (never cut). A reason that
// only repeats the missing part is left out.
export function checkNote(check: Pick<CheckResult, "missing" | "reason">): string {
  const missing = check.missing?.trim() ?? "";
  const reason = check.reason?.trim() ?? "";
  if (!reason || reason === missing) return missing;
  if (!missing) return `The check's reason: ${reason}`;
  return `${missing}${/[.!?]$/.test(missing) ? "" : "."} The check's reason: ${reason}`;
}

const oneLine = (v: unknown) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "");

// A check call's arguments, read here once for the server tool (which answers
// the model) and the plan runner alike. Unknown fields are ignored. A done
// answer that still names something missing is refused rather than guessed
// at: it is the misread this tool exists to end. An error says what to fix,
// for the model to call again.
export function readStepCheck(args: unknown): { check: StepCheckAnswer } | { error: string } {
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  if (typeof a.done !== "boolean") return { error: "done must be true or false" };
  const reason = oneLine(a.reason);
  if (!reason) return { error: "reason is required: one short sentence on why" };
  if (reason.length > MAX_VERDICT_REASON_CHARS) {
    return { error: `reason is ${reason.length} characters; shorten it to under ${MAX_VERDICT_REASON_CHARS} and call again` };
  }
  if (a.missing !== undefined && a.missing !== null && typeof a.missing !== "string") {
    return { error: "missing must be a string" };
  }
  const missing = oneLine(a.missing);
  if (a.done) {
    if (missing) return { error: "done is true but missing names something: set done to false if the step still needs it, or leave missing out" };
    return { check: { done: true, reason } };
  }
  if (!missing) return { error: "missing is required when done is false: say what the step still needs" };
  if (missing.length > MAX_CHECK_MISSING_CHARS) {
    return { error: `missing is ${missing.length} characters; shorten it to under ${MAX_CHECK_MISSING_CHARS} and call again` };
  }
  return { check: { done: false, missing, reason } };
}

// After a step whose folder's check command failed. Unlike the model check,
// the command isn't argued with: its output is the fix list.
export function commandFailedPrompt(i: number, command: string, output: string): string {
  return (
    `After step ${i + 1}, the check command \`${command}\` failed:\n\n${clip(output, 6000)}\n\n` +
    "Fix what it reports, then reply with one line saying what you changed."
  );
}

// The tool the model answers disputePrompt with, offered in that reply only
// (onlyIn "stepDispute" on the server's spec). It replaced a STEP DONE / STEP
// NOT DONE line that meant two things: a model wrote "The check was right",
// fixed the step and ended with STEP DONE meaning "done now", which read as
// "the check is wrong". Two fixed fields keep the two questions apart, and
// the runner matches them directly instead of searching the text.
export const STEP_VERDICT_TOOL = "report_step_verdict";
export const MAX_VERDICT_REASON_CHARS = 300;

export interface StepVerdict {
  // The check's finding was right when it ran (the step wasn't done then).
  checkWasRight: boolean;
  // The step is done now, after any fix made in this reply.
  stepDoneNow: boolean;
  reason: string;
}

// A verdict call's arguments, read here once for the server tool (which
// answers the model) and the plan runner alike. Unknown fields are ignored.
// An error says what to fix, for the model to call again.
export function readStepVerdict(args: unknown): { verdict: StepVerdict } | { error: string } {
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  const missing = (["check_was_right", "step_done_now"] as const).filter((k) => typeof a[k] !== "boolean");
  if (missing.length) return { error: `${missing.join(" and ")} must be true or false` };
  const reason = typeof a.reason === "string" ? a.reason.trim().replace(/\s+/g, " ") : "";
  if (!reason) return { error: "reason is required: one short sentence on why" };
  if (reason.length > MAX_VERDICT_REASON_CHARS) {
    return { error: `reason is ${reason.length} characters; shorten it to under ${MAX_VERDICT_REASON_CHARS} and call again` };
  }
  return { verdict: { checkWasRight: a.check_was_right as boolean, stepDoneNow: a.step_done_now as boolean, reason } };
}

// The retry after a failed check. The check is a model too and can be wrong,
// and a small model told it failed agrees and "fixes" what isn't broken (it
// said a parameter was undefined, renamed nothing and claimed a fix). So it
// must look before it answers: read the files, quote the lines that settle it,
// and say whether the check is right. weighDispute then tests that answer
// against what it actually read. The answer is a call to STEP_VERDICT_TOOL,
// alone in its round, with its two questions asked apart.
export function disputePrompt(i: number, missing: string): string {
  return (
    `The check says step ${i + 1} isn't done: ${missing}\n\n` +
    "The check can be wrong: it saw only parts of the changes. Before you change anything, read the files " +
    "it's about with read_file and quote, in a code block, the lines that show whether it's right. If the " +
    "step isn't done, fix it. If it is, change nothing.\n\n" +
    `Then call ${STEP_VERDICT_TOOL} once, on its own with no other tool call beside it, as the last thing in ` +
    "your reply. check_was_right: true if the check's finding was right when it ran (the step wasn't done " +
    "then). step_done_now: true if the step is done now, after any fix you made. They are separate " +
    "questions: a check that was right, then fixed, is check_was_right true and step_done_now true. " +
    "reason: one short sentence on why."
  );
}

// Asked once when the reply to disputePrompt has no verdict call that counts
// (none, refused, or made beside other calls). The tool is offered again; a
// second miss is no verdict, and the check looks again.
export function verdictMissingPrompt(): string {
  return (
    `Your reply has no ${STEP_VERDICT_TOOL} call on its own. Call it now, once, with no other tool call ` +
    "beside it, with check_was_right, step_done_now and reason as asked above. Don't change anything else."
  );
}

// What the commands and reads of one step printed, each result under the call
// that made it (its name and command or path). `messages` is the step's turn.
export function stepOutput(messages: ChatMessage[]): string {
  const calls = new Map(messages.flatMap((m) => m.toolCalls ?? []).map((c) => [c.id, c]));
  return messages
    .filter((m) => m.role === "tool")
    .map((m) => {
      const c = calls.get(m.toolCallId!);
      let a: any = {};
      try {
        a = JSON.parse(c?.arguments ?? "{}");
      } catch {
        // The result says the arguments were bad.
      }
      const what = c ? `${c.name} ${a?.command ?? a?.path ?? ""}`.trim() : "tool";
      return `$ ${what}\n${m.content}`;
    })
    .join("\n\n");
}

// How much of a step's output a recovery round sees. The end: what a failed
// command printed last is what blocks the step (clip keeps the start).
const MAX_RECOVERY_OUTPUT = 3000;

// The tool a recovery reply asks the user with, offered in recovery replies
// only (onlyIn "stepRecovery" on the server's spec). It replaced a
// `QUESTION: …` last line searched for in the text, where any line that
// happened to start that way stopped the step. Most recovery replies just fix
// things, so no call is the normal case: a fix reply, and the check looks again.
export const STEP_QUESTION_TOOL = "ask_step_question";
export const MAX_STEP_QUESTION_CHARS = 400;

// A question call's arguments, read here once for the server tool (which
// answers the model) and the plan runner alike. Unknown fields are ignored.
// An error says what to fix, for the model to call again.
export function readStepQuestion(args: unknown): { question: string } | { error: string } {
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  if (a.question !== undefined && a.question !== null && typeof a.question !== "string") {
    return { error: "question must be a string" };
  }
  const question = typeof a.question === "string" ? a.question.trim().replace(/\s+/g, " ") : "";
  if (!question) return { error: "question is required: one short sentence for the user, with the options" };
  if (question.length > MAX_STEP_QUESTION_CHARS) {
    return { error: `question is ${question.length} characters; shorten it to under ${MAX_STEP_QUESTION_CHARS} and call again` };
  }
  return { question };
}

// The tool a plan step's own reply says how it ended with: finished, or
// blocked with a question for the user. Offered in every plan step reply,
// whether the step check is on or off (onlyIn "stepResult" on the server's
// spec; runnerReply adds it to every step request), never in a main-chat
// reply or a check. A step that stopped to ask in words
// ("Step 2 is not done — I stopped to ask") was counted done with the check
// off: words decide nothing, only this call does (stepResult reads it).
// STEP_RESULT_TOOL itself is defined above STEP_STUCK_NOTE, which names it.
export type StepResult = { finished: true } | { finished: false; question: string };

// A result call's arguments, read here once for the server tool (which
// answers the model) and the plan runner alike. Unknown fields are ignored.
// An error says what to fix, for the model to call again.
export function readStepResult(args: unknown): { result: StepResult } | { error: string } {
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  if (typeof a.finished !== "boolean") return { error: "finished must be true or false" };
  const hasQuestion = typeof a.question === "string" && a.question.trim() !== "";
  if (a.finished) {
    if (hasQuestion) {
      return { error: "a finished step asks no question: leave question out, or set finished to false if you need the user's answer" };
    }
    return { result: { finished: true } };
  }
  const read = readStepQuestion(a);
  if ("error" in read) {
    return { error: read.error.startsWith("question is required") ? "question is required when finished is false: one short sentence for the user, with the options" : read.error };
  }
  return { result: { finished: false, question: read.question } };
}

// A plan step reply's last STEP_RESULT_TOOL call that counts, and the index
// of the message that made it, or null when there is none. A call counts
// when it is alone in its round (beside other calls, it may not cover what
// they did) and its arguments read cleanly (one the tool refused was
// answered with what to fix). No call that counts is never "finished".
// `messages` is the step's reply, or its run.
export function stepResult(messages: ChatMessage[]): { result: StepResult; at: number } | null {
  for (let at = messages.length - 1; at >= 0; at--) {
    const calls = messages[at].toolCalls ?? [];
    if (calls.length !== 1 || calls[0].name !== STEP_RESULT_TOOL) continue;
    let args: unknown;
    try {
      args = JSON.parse(calls[0].arguments || "{}");
    } catch {
      continue;
    }
    const read = readStepResult(args);
    if ("result" in read) return { result: read.result, at };
  }
  return null;
}

// The question a step reply asks by reporting itself blocked (stepResult's
// finished: false), or null: no report, or the last one says finished.
export function stepBlockedQuestion(messages: ChatMessage[]): string | null {
  const r = stepResult(messages)?.result;
  return r && !r.finished ? r.question : null;
}

// Asked once when a step's reply ends with no STEP_RESULT_TOOL call that
// counts. The tool is offered again (every step reply has it); a second miss
// leaves the step not done (NO_RESULT_STEP_NOTE) and the run stops: a step
// that never said it finished is never counted done.
export function stepResultMissingPrompt(): string {
  return (
    `Your reply has no ${STEP_RESULT_TOOL} call on its own, so the step can't be counted done. If the step's ` +
    `work is finished and checked, call ${STEP_RESULT_TOOL} now with finished: true. If you are blocked or ` +
    "need the user's choice, call it with finished: false and question: one short sentence with the options. " +
    "Call it once, with no other tool call beside it, then end your reply."
  );
}

// The note on a step that never reported finishing, after the reminder.
export const NO_RESULT_STEP_NOTE = `The step never reported finishing: it didn't call ${STEP_RESULT_TOOL}, even after a reminder.`;

// After the dispute retry the check still says the step isn't done: the step
// is blocked, and the model works out why from what its commands printed.
// A fix that would discard someone's work, or needs a choice, is a question
// for the user: a STEP_QUESTION_TOOL call, alone in its round
// (recoveryQuestion reads it). Words in the text decide nothing.
export function recoveryPrompt(i: number, missing: string, output: string): string {
  const shown =
    output.length > MAX_RECOVERY_OUTPUT ? `(earlier output cut)\n${output.slice(-MAX_RECOVERY_OUTPUT)}` : output;
  return (
    `Step ${i + 1} is blocked: the check says it isn't done: ${missing}\n\n` +
    `What the commands of this step printed:\n${shown || "(nothing)"}\n\n` +
    "Work out why it's blocked from what the commands printed. Fix it with safe, reversible actions " +
    "(stash, switch branch, rerun the command). If the fix would discard someone's work or needs a " +
    `choice, do NOT act: call ${STEP_QUESTION_TOOL} once, on its own with no other tool call beside it, ` +
    "with question: one short sentence with the options. The step then waits for the user's answer. " +
    `Otherwise, don't call ${STEP_QUESTION_TOOL}: fix it and end with one line saying what you changed.`
  );
}

// The question a recovery reply asks: its last STEP_QUESTION_TOOL call that
// counts, or null (a fix reply). A call counts when it is alone in its round
// (beside other calls, the model acted as well as asked) and its arguments
// read cleanly (one the tool refused was answered with what to fix).
// `messages` is the recovery reply.
export function recoveryQuestion(messages: ChatMessage[]): string | null {
  for (let at = messages.length - 1; at >= 0; at--) {
    const calls = messages[at].toolCalls ?? [];
    if (calls.length !== 1 || calls[0].name !== STEP_QUESTION_TOOL) continue;
    let args: unknown;
    try {
      args = JSON.parse(calls[0].arguments || "{}");
    } catch {
      continue;
    }
    const read = readStepQuestion(args);
    if ("question" in read) return read.question;
  }
  return null;
}

export interface Dispute {
  // The last verdict call that counts (lastVerdict), or null when there is
  // none: then nothing is claimed and the check looks again.
  verdict: StepVerdict | null;
  // It called read_file during this run of the step.
  read: boolean;
  // Lines it quoted, and those that aren't in anything it read.
  quotes: number;
  unmatched: string[];
  // It changed files or ran a command, so the check should look again.
  changed: boolean;
  // The verdict's reason, or "" without one.
  reason: string;
}

// Code a reply quotes: the lines of its code blocks, and inline code long
// enough to be a line rather than a name (any name matches somewhere).
const norm = (s: string) => s.replace(/\s+/g, " ").trim();
function quotesIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) out.push(...m[1].split("\n"));
  for (const m of text.replace(/```[\s\S]*?```/g, "").matchAll(/`([^`\n]+)`/g)) out.push(m[1]);
  // Small models copy line numbers in ("20:  connectorId: string,"), label
  // a quote with a comment ("// Lines 114-130 show the search route"), and
  // skip parts with "...": none of those are claims about the file.
  return out
    .filter((q) => !/^\s*(\/\/|#)\s*lines?\s+\d/i.test(q) && !/^\s*(\.\.\.|…)\s*$/.test(q))
    .map((q) => norm(q.replace(/^\s*\d+\s*[:|]\s?/, "")))
    .filter((q) => q.length >= 12);
}

// The last verdict call in `messages` that counts, and the index of the
// message that made it. A call counts when it is alone in its round (the
// only tool call of its message: beside other calls, the verdict may not
// cover what they did) and its arguments read cleanly (one the tool refused
// was answered with what to fix, and the model was to call again).
function lastVerdict(messages: ChatMessage[]): { verdict: StepVerdict; at: number } | null {
  for (let at = messages.length - 1; at >= 0; at--) {
    const calls = messages[at].toolCalls ?? [];
    if (calls.length !== 1 || calls[0].name !== STEP_VERDICT_TOOL) continue;
    let args: unknown;
    try {
      args = JSON.parse(calls[0].arguments || "{}");
    } catch {
      continue;
    }
    const read = readStepVerdict(args);
    if ("verdict" in read) return { verdict: read.verdict, at };
  }
  return null;
}

// Tests a retry turn's answer to disputePrompt against the tool calls. The
// verdict is the verdict tool's call (lastVerdict); words in the text decide
// nothing. A claim the check was wrong counts only with quotes from files it
// read; the quotes are in the last text written up to the verdict call
// (usually the call's own message; text after it is a sign-off).
// `messages` is the retry turn, with verdictMissingPrompt's reply if it was
// asked; `step` is this run of the step, retry included, since a read in the
// step's first turn is as good (the model read the file there, then quoted
// it correctly in the retry).
export function weighDispute(messages: ChatMessage[], step: ChatMessage[]): Dispute {
  const results = new Map(step.filter((m) => m.role === "tool").map((m) => [m.toolCallId!, m.content]));
  const ok = (id: string) => !(results.get(id) ?? "Error:").startsWith("Error:");
  const calls = messages.flatMap((m) => m.toolCalls ?? []);
  const readCalls = step.flatMap((m) => m.toolCalls ?? []).filter((c) => c.name === "read_file" && ok(c.id));
  const seen = norm(readCalls.map((c) => results.get(c.id)).join("\n"));
  const found = lastVerdict(messages);
  const upTo = found ? messages.slice(0, found.at + 1) : messages;
  const replyText = [...upTo].reverse().find((m) => m.role === "assistant" && m.content.trim())?.content ?? "";
  const quotes = quotesIn(replyText);
  return {
    verdict: found?.verdict ?? null,
    read: readCalls.length > 0,
    quotes: quotes.length,
    unmatched: quotes.filter((q) => !seen.includes(q)),
    changed: calls.some((c) => CHANGING_TOOLS.includes(c.name) && ok(c.id)),
    reason: found?.verdict.reason ?? "",
  };
}

// Whether a "check was wrong" answer showed it: read, quoted, and every quote
// is in what it read. Without that it's the model's word against the check's.
export const disputeHolds = (d: Dispute) => d.read && d.quotes > 0 && d.unmatched.length === 0;

// The note on a step whose check the model disputed, in the verdict call's
// words: the check was wrong, whether the step is done now (the two answers
// apart, as asked), and its reason.
export function disputeNote(missing: string, d: Dispute): string {
  const said = `The check said: ${missing}`;
  const claim = !d.verdict || d.verdict.stepDoneNow
    ? "the check was wrong and the step is done now"
    : "the check was wrong, but the step isn't done now";
  const reason = d.reason ? clip(d.reason, MAX_VERDICT_REASON_CHARS) : "";
  if (disputeHolds(d)) return `Check disputed. Needs your input. ${said}. Llama says ${claim}${reason ? `: ${reason}` : "."}`;
  const why = !d.read
    ? "without reading the files"
    : d.quotes === 0
      ? "without quoting the files"
      : `quoting lines that aren't in the files it read (${clip(d.unmatched[0], 80)})`;
  return `${said}. Llama says ${claim}, but ${why}.${reason ? ` Its reason: ${reason}` : ""}`;
}
