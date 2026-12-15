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

// What a side question may use while a plan runs (backend/sessions/aside.ts). A side
// question can't ask the user for approval, so this is an explicit read-only
// list: no writes, no run_command, and nothing that changes the plan or todos.
export const ASIDE_TOOLS: ReadonlySet<string> = new Set([
  "list_directory",
  "read_file",
  "find_files",
  "grep",
  "locate_path",
  "web_search",
  "fetch_url",
  "read_plan_results",
  "summarize_plan_results",
  "load_skill",
]);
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

// Added to every step: a step can't change the plan, so one it can't do says so.
// The unfinished step is checked and, if blocked, recoveryPrompt lets it ask.
export const STEP_STUCK_NOTE =
  "If you can't do this step as written, say why in your reply and stop, or ask the user what to do. The plan is not yours to change.";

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
  userNotes: string[] = [],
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
  // What the user said to the run after it began. A fresh context has not
  // seen those messages, and they may change how this step is done.
  if (userNotes.length) {
    parts.push(`The user sent these messages while the plan was running:\n${userNotes.map((n) => `- ${n}`).join("\n")}`);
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
// Reads a check makes before it must answer; it answers without tools then.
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
  "wrote it, and a claim the code doesn't back up doesn't. When you're done reading, answer with exactly " +
  "one line: DONE, or `MISSING: <one short plain sentence saying what is not done, no more than about " +
  "20 words>`. Keep it short: the line is shown as you write it. A step that only needed reading or " +
  "checking is DONE if the reply reports what it found. What the step's commands and reads printed is " +
  "shown too: command output shown there counts as evidence, for example a test run, a git listing or a " +
  "page measurement.";

// Sent as a user message before the check's last round, which has no tools.
export const REVIEW_ANSWER_NOW =
  "You have used all your reads and have no tools now. Do not write tool calls. Answer now with exactly " +
  "one line: DONE, or `MISSING: <what is not done, in about 20 words or fewer>`.";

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
    read,
  }: {
    connectorId: string;
    kind?: Kind;
    api?: Api;
    model: string;
    options?: ModelOptions;
    room: number;
    tools: unknown[];
    read: (call: ToolCall) => Promise<string>;
  },
  step: string,
  messages: ChatMessage[],
  own: WholeFile[],
  others: WholeFile[],
  signal: AbortSignal,
): Promise<{ done: boolean; missing?: string }> {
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
  let answer = "";
  for (let round = 0; ; round++) {
    answer = "";
    const last = round >= MAX_CHECK_ROUNDS;
    // The last round has no tools; say so, or the model writes a tool call as text.
    if (last) history.push({ role: "user", content: REVIEW_ANSWER_NOW });
    const { toolCalls } = await host.streamChat(
      // The connection decides what the settings mean for a check's rounds.
      { connectorId, kind, api, model, options, purpose: { kind: "stepCheck", round }, messages: history, tools: last ? undefined : tools },
      (d) => (answer += d.content ?? ""),
      signal,
    );
    if (last || toolCalls.length === 0) break;
    history.push({ role: "assistant", content: answer, toolCalls });
    for (const call of toolCalls) {
      const result = CHECK_TOOLS.has(call.name) ? await read(call) : `Error: ${call.name} isn't available to the check`;
      history.push({ role: "tool", toolCallId: call.id, content: result });
    }
  }
  // An answer with no verdict is shown as written, so a model that wrote a
  // tool call as text can be seen doing it.
  return parseVerdict(answer) ?? { done: false, missing: `the check gave no clear answer: ${clip(answer.trim(), 200) || "(empty)"}` };
}

// The check's answer: `MISSING: <what>` anywhere, or else a line that is DONE
// (the last such line wins). "NOT DONE", "not done yet" and a DONE inside a
// sentence are no verdict: an answer that says the step isn't done must not
// tick it off. Markup a model wraps the word in (`**DONE**`) is ignored.
export function parseVerdict(answer: string): { done: boolean; missing?: string } | null {
  const missing = answer.match(/MISSING:\s*(.+)/i);
  if (missing) return { done: false, missing: missing[1].trim() };
  const lines = answer.split("\n").map((l) => l.replace(/[*_`>#]/g, "").trim());
  const done = lines.reverse().find((l) => /^DONE\b/i.test(l) || /\b(NOT|ISN'T|ISNT)\s+(YET\s+)?DONE\b/i.test(l));
  return done && /^DONE\b/i.test(done) && !/\bnot\b/i.test(done) ? { done: true } : null;
}

// The retry after a failed check. The check is a model too and can be wrong,
// and a small model told it failed agrees and "fixes" what isn't broken (it
// said a parameter was undefined, renamed nothing and claimed a fix). So it
// must look before it answers: read the files, quote the lines that settle it,
// and say whether the check is right. weighDispute then tests that answer
// against what it actually read. The verdict is about the step, not the
// check: asked for CHECK RIGHT / CHECK WRONG, the model showed the step was
// done and then wrote "CHECK RIGHT", meaning the step was right.
// After a step whose folder's check command failed. Unlike the model check,
// the command isn't argued with: its output is the fix list.
export function commandFailedPrompt(i: number, command: string, output: string): string {
  return (
    `After step ${i + 1}, the check command \`${command}\` failed:\n\n${clip(output, 6000)}\n\n` +
    "Fix what it reports, then reply with one line saying what you changed."
  );
}

// With the step check off, nothing judges a step but its own reply. A reply
// that ends with no text and made no change did nothing: models stop after
// their thinking with an empty reply, and a step that only read files counts
// as nothing too. A change call that came back with an Error: changed nothing.
// `messages` is the step's turn so far, from its "Do step" on.
export function stepDidNothing(messages: ChatMessage[]): boolean {
  const results = new Map(messages.filter((m) => m.role === "tool").map((m) => [m.toolCallId!, m.content]));
  const changed = messages
    .flatMap((m) => m.toolCalls ?? [])
    .some((c) => CHANGING_TOOLS.includes(c.name) && !(results.get(c.id) ?? "Error:").startsWith("Error:"));
  const last = [...messages].reverse().find((m) => m.role === "assistant");
  return !changed && !last?.content.trim();
}

// Sent once when a step did nothing (stepDidNothing) with the step check off.
export function emptyStepPrompt(i: number): string {
  return (
    `Step ${i + 1} isn't done: your reply ended without any text, and no file was written or edited and no ` +
    "command was run. Planning in your thinking doesn't count: only tool calls and your reply do. " +
    "Do the step now, then end with a short reply saying what you did. If you can't do it, say why."
  );
}

export function disputePrompt(i: number, missing: string): string {
  return (
    `The check says step ${i + 1} isn't done: ${missing}\n\n` +
    "The check can be wrong: it saw only parts of the changes. Before you change anything, read the files " +
    "it's about with read_file and quote, in a code block, the lines that show whether it's right. Then " +
    "end with one line: STEP NOT DONE if the check is right, or STEP DONE if the check is wrong. If the " +
    "step isn't done, fix it first. If it is, change nothing. Say why in one short sentence before that line."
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

// After the dispute retry the check still says the step isn't done: the step
// is blocked, and the model works out why from what its commands printed.
// A fix that would discard someone's work, or needs a choice, is a question
// for the user: parseQuestion finds it.
export function recoveryPrompt(i: number, missing: string, output: string): string {
  const shown =
    output.length > MAX_RECOVERY_OUTPUT ? `(earlier output cut)\n${output.slice(-MAX_RECOVERY_OUTPUT)}` : output;
  return (
    `Step ${i + 1} is blocked: the check says it isn't done: ${missing}\n\n` +
    `What the commands of this step printed:\n${shown || "(nothing)"}\n\n` +
    "Work out why it's blocked from what the commands printed. Fix it with safe, reversible actions " +
    "(stash, switch branch, rerun the command). If the fix would discard someone's work or needs a " +
    "choice, do NOT act: end with one line, `QUESTION: <one short sentence with the options>`. Otherwise, " +
    "fix it and end with one line saying what you changed."
  );
}

// The question a recovery reply ends with: its last line starting with
// "QUESTION:", or null. Parsed like MISSING in reviewStep.
export function parseQuestion(text: string): string | null {
  // [ \t], not \s: \s would run over the line break and take the next line (or
  // nothing, for an empty "QUESTION:") as the question.
  const found = [...text.matchAll(/^[ \t]*QUESTION:[ \t]*(\S.*)$/gim)];
  const last = found[found.length - 1];
  return last ? last[1].trim() : null;
}

export interface Dispute {
  // Whether the check is right: "STEP NOT DONE" agrees with it, "STEP DONE" doesn't.
  verdict: "right" | "wrong" | null;
  // It called read_file during this run of the step.
  read: boolean;
  // Lines it quoted, and those that aren't in anything it read.
  quotes: number;
  unmatched: string[];
  // It changed files or ran a command, so the check should look again.
  changed: boolean;
  // Its reply, without the verdict line.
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

// Tests a retry turn's answer to disputePrompt against the tool calls: a
// claim the check is wrong counts only with quotes from files it read.
// `messages` is the retry turn; `step` is this run of the step, retry
// included, since a read in the step's first turn is as good (the model read
// the file there, then quoted it correctly in the retry).
export function weighDispute(messages: ChatMessage[], step: ChatMessage[]): Dispute {
  const results = new Map(step.filter((m) => m.role === "tool").map((m) => [m.toolCallId!, m.content]));
  const ok = (id: string) => !(results.get(id) ?? "Error:").startsWith("Error:");
  const calls = messages.flatMap((m) => m.toolCalls ?? []);
  const readCalls = step.flatMap((m) => m.toolCalls ?? []).filter((c) => c.name === "read_file" && ok(c.id));
  const seen = norm(readCalls.map((c) => results.get(c.id)).join("\n"));
  const replyText = [...messages].reverse().find((m) => m.role === "assistant" && m.content.trim())?.content ?? "";
  const verdicts = [...replyText.matchAll(/STEP (NOT )?DONE/gi)];
  const last = verdicts[verdicts.length - 1];
  const quotes = quotesIn(replyText);
  return {
    verdict: !last ? null : last[1] ? "right" : "wrong",
    read: readCalls.length > 0,
    quotes: quotes.length,
    unmatched: quotes.filter((q) => !seen.includes(q)),
    changed: calls.some((c) => CHANGING_TOOLS.includes(c.name) && ok(c.id)),
    reason: norm(replyText.replace(/```[\s\S]*?```/g, " ").replace(/STEP (NOT )?DONE/gi, "")),
  };
}

// Whether a "check is wrong" answer showed it: read, quoted, and every quote
// is in what it read. Without that it's the model's word against the check's.
export const disputeHolds = (d: Dispute) => d.read && d.quotes > 0 && d.unmatched.length === 0;

// The note on a step whose check the model disputed.
export function disputeNote(missing: string, d: Dispute): string {
  const said = `The check said: ${missing}`;
  if (disputeHolds(d)) return `Check disputed. Needs your input. ${said}. Llama says the check is wrong: ${clip(d.reason, 300)}`;
  const why = !d.read
    ? "without reading the files"
    : d.quotes === 0
      ? "without quoting the files"
      : `quoting lines that aren't in the files it read (${clip(d.unmatched[0], 80)})`;
  return `${said}. Llama says the check is wrong, but ${why}.`;
}
