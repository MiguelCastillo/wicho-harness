// Pure helper functions extracted from Chat.tsx.

import type { ChatMessage, ToolCall, EndKind } from "../types/index.ts";
import { END_LINES } from "./runEnd.ts";

// Distributes token counts across messages, so the chat display shows roughly
// how many tokens each message used based on its share of total content length.
export function shareTokens(history: ChatMessage[], indexes: number[], tokens: number): ChatMessage[] {
  const chars = indexes.reduce((n, i) => n + history[i].content.length, 0) || 1;
  const next = [...history];
  for (const i of indexes) {
    const m = next[i];
    next[i] = { ...m, stats: { ms: m.stats?.ms ?? 0, tokens: Math.round((tokens * m.content.length) / chars) } };
  }
  return next;
}

// Same tool call, even if the model spaced its JSON differently. Used to
// detect repeated calls in a single reply (the third identical call is
// skipped to break loops).
export function callKey(call: ToolCall): string {
  try {
    return `${call.name} ${JSON.stringify(JSON.parse(call.arguments))}`;
  } catch {
    return `${call.name} ${call.arguments}`;
  }
}

// Tool names that mutate disk; a successful run of one resets the repeat
// counter, because the same read/search may now find different content. The
// repeat guard (agent.ts) and the same-call violation (violations.ts) share it.
export const CHANGES_DISK = new Set(["write_file", "edit_file", "run_command", "create_worktree", "remove_worktree"]);

// The first lines of a check command's output, for a step's note: past its
// "$ command" line, without the "[exit code N]" line.
export function commandSummary(output: string): string {
  const lines = output.split("\n").slice(1, -1).filter((l) => l.trim());
  const text = lines.slice(0, 2).join(" ").trim() || "(no output)";
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

// The INTERRUPTED constant, extracted so failureLine is pure.
export const INTERRUPTED = "interrupted";

// The failure to show for a session. A run saves "interrupted" in its session
// for as long as a request is in flight (so a reload mid-reply doesn't look
// like a finished one); while that run is still going, the reply is streaming
// fine and the mark is not a failure. Any other failure, and "interrupted" in a
// session with no live run, is real.
export function shownFailure(failed: string | null | undefined, running: boolean): string | null {
  if (!failed) return null;
  return running && failed === INTERRUPTED ? null : failed;
}

const MESSAGE_CUT = 160;

// The error a reply ends with when its next request would not fit the model's
// window (the guard in agent.ts). It carries how many tool calls the reply made
// and whether it was a plan step, so failureLine can say both.
export const windowFullError = (calls: number, step: boolean): string =>
  `The model's window is full after ${calls} tool call${calls === 1 ? "" : "s"}${step ? " in a plan step" : ""}.`;
const WINDOW_FULL = /^(?:Error: )?The model's window is full after (\d+) tool calls?( in a plan step)?\.$/;
export const isWindowFull = (failed: string): boolean => WINDOW_FULL.test(failed);

// What happened to a failed reply, in the user's terms. `who` is the
// connector's name or kind. Our server answers 502 when it can't reach the
// llama server; a TypeError means the request never got an answer at all. A
// 4xx like "Error: POST /v1/messages: 400 <message>" was an answer: say who
// gave it and what it said, cut short (the full error is in the tooltip).
export function failureLine(failed: string, who = "the llama server", endedBy?: EndKind | null): string {
  // A run that was cut short on purpose or by a restart says so, whatever else was saved.
  if (endedBy) return END_LINES[endedBy];
  const name = who.trim() || "the llama server";
  const sentence = name.charAt(0).toUpperCase() + name.slice(1);
  if (failed === INTERRUPTED) return "The reply was cut off.";
  // Wording from windowFullError above: nothing was sent, so no server is named.
  const full = WINDOW_FULL.exec(failed);
  if (full) {
    const calls = `${full[1]} tool call${full[1] === "1" ? "" : "s"}`;
    return full[2]
      ? `This step has used the model's whole window after ${calls}, so no more requests were sent. Continue picks the step up where it stopped, summarizing it first if it still doesn't fit; work saved in files stays.`
      : `This reply has used the model's whole window after ${calls}, so no more requests were sent. Nothing was cut from the chat.`;
  }
  if (failed.startsWith("TypeError") || failed.includes(": 502 ")) return `Couldn't reach ${name}.`;
  const rejected = /^(?:Error: )?POST \S+: 4\d\d\s+([\s\S]*)$/.exec(failed);
  if (rejected) {
    const message = rejected[1].replace(/\s+/g, " ").trim();
    if (message) {
      const cut = message.length > MESSAGE_CUT ? `${message.slice(0, MESSAGE_CUT).trimEnd()}…` : message;
      return `${sentence} rejected the request: ${cut}`;
    }
  }
  // An error event inside a stream, or an empty reply (wording from shared/api.ts).
  const streamed = /^(?:Error: )?Stream error \(([^)]*)\):\s*([\s\S]*)$/.exec(failed);
  if (streamed) {
    const message = streamed[2].replace(/\s+/g, " ").trim() || streamed[1];
    return `${sentence} returned an error: ${message.length > MESSAGE_CUT ? `${message.slice(0, MESSAGE_CUT).trimEnd()}…` : message}`;
  }
  const plain = /^(?:Error: )?(The model (?:sent nothing|declined)[^\n]*)$/.exec(failed);
  if (plain) return plain[1];
  return `${sentence} returned an error.`;
}

// The model sent nothing. The wording is the one the wires use (EMPTY_REPLY in
// shared/connections/wires/messages.ts); the harness may not import it.
export function isEmptyReply(e: unknown): boolean {
  return /The model sent nothing/.test(String((e as any)?.message ?? e));
}
